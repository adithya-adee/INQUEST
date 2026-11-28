// devnet:setup / devnet:demo pure parts: cluster guard, RPC retry/fallback,
// idempotent setup decisions (pinned against real SAS + gate bytes in LiteSVM),
// links.md rendering, args/env parsing and key loading. No network.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKeyPairSignerFromPrivateKeyBytes, lamports, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import { beforeAll, describe, expect, it } from "vitest";
import { GATE_PROGRAM_ID, SAS_PROGRAM_ID, SCHEMA_LAYOUT, buildSignedTransaction, configPda, planSetup } from "@inquest/publisher";
import { ClusterError, DEVNET_GENESIS, MAINNET_GENESIS, TESTNET_GENESIS, assertRpcUrl, checkGenesis, explorerCluster } from "../devnet/cluster.js";
import { RpcError, RpcHttpError, RpcPool, backoffMs, isTransient } from "../devnet/rpc.js";
import { CONFIG_LEN, decideConfig, decideCredential, decideSchema, decodeConfig, type WantConfig } from "../devnet/setup-plan.js";
import { renderLinksMd, txUrl, addressUrl, type LinksData } from "../devnet/links.js";
import { DEFAULT_RPC_URL, UsageError, formatSol, keyLoadReason, keyPaths, loadRoleKeys, parseDevnetArgs } from "../devnet/args.js";
import { DEVNET_ENV_KEYS, WEB_DEVNET_HINT, formatDevnetEnv, portableKeyPath, readDevnetEnv } from "../devnet/env.js";
import { gateIx, initConfigIx, setEnclavePolicyIx } from "../local/gate-ix.js";
import { changeAuthorizedSignersIx } from "../local/sas-signers.js";
import { checkUpgradeAuthority, programDataPda } from "../local/upgradeable.js";
import { setUpgradeAuthority } from "./upgradeable-svm.js";
import { PATHS } from "../local/paths.js";
import { GATE_POLICY } from "../local/policy.js";

const LOCAL_GENESIS = "4mMcRvmSNcrQ3Y3fiT6rtk7iqGGsHuiTNxkLgYnbnsmD";
const noSleep = async () => {};

/** Fake JSON-RPC server: `handler(url, method)` returns a result, an error object, or an HTTP status. */
function fakeFetch(handler: (url: string, method: string) => { result?: unknown; error?: unknown; status?: number }) {
  const calls: { url: string; method: string }[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const { method } = JSON.parse(String(init?.body)) as { method: string };
    calls.push({ url, method });
    const r = handler(url, method);
    if (r.status && r.status !== 200) return new Response("busy", { status: r.status });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, ...(r.error ? { error: r.error } : { result: r.result }) }), { status: 200 });
  }) as typeof globalThis.fetch;
  return { f, calls };
}

describe("cluster guard", () => {
  it("accepts devnet", () => {
    expect(checkGenesis(DEVNET_GENESIS)).toEqual({ kind: "devnet", genesis: DEVNET_GENESIS });
  });
  it("refuses mainnet, even when --allow-cluster names it", () => {
    expect(() => checkGenesis(MAINNET_GENESIS)).toThrow(/refusing mainnet/);
    expect(() => checkGenesis(MAINNET_GENESIS, MAINNET_GENESIS)).toThrow(ClusterError);
  });
  it("refuses unknown clusters and testnet without the flag", () => {
    expect(() => checkGenesis(LOCAL_GENESIS)).toThrow(/unknown cluster.*--allow-cluster/);
    expect(() => checkGenesis(TESTNET_GENESIS)).toThrow(/testnet/);
    expect(() => checkGenesis(LOCAL_GENESIS, DEVNET_GENESIS)).toThrow(ClusterError);
  });
  it("accepts exactly the cluster named by --allow-cluster", () => {
    expect(checkGenesis(LOCAL_GENESIS, LOCAL_GENESIS)).toEqual({ kind: "custom", genesis: LOCAL_GENESIS });
  });
  it("refuses mainnet hostnames and non-http URLs before any request", () => {
    expect(() => assertRpcUrl("https://api.mainnet-beta.solana.com")).toThrow(/mainnet/);
    expect(() => assertRpcUrl("ws://127.0.0.1:8900")).toThrow(/http/);
    expect(() => assertRpcUrl("not a url")).toThrow(/not a URL/);
    expect(() => assertRpcUrl(DEFAULT_RPC_URL)).not.toThrow();
  });

  it("verifyCluster checks every endpoint and refuses a mainnet fallback", async () => {
    const { f } = fakeFetch((url) => ({ result: url.includes("fallback") ? MAINNET_GENESIS : DEVNET_GENESIS }));
    await expect(new RpcPool(["http://primary", "http://fallback"], { fetch: f, sleep: noSleep }).verifyCluster()).rejects.toThrow(/mainnet/);
  });
  it("verifyCluster passes devnet, refuses a disagreeing fallback, drops an unreachable one", async () => {
    const ok = fakeFetch(() => ({ result: DEVNET_GENESIS }));
    expect((await new RpcPool(["http://a"], { fetch: ok.f, sleep: noSleep }).verifyCluster()).kind).toBe("devnet");

    const split = fakeFetch((url) => ({ result: url.includes("b") ? LOCAL_GENESIS : DEVNET_GENESIS }));
    await expect(new RpcPool(["http://a", "http://b"], { fetch: split.f, sleep: noSleep }).verifyCluster(LOCAL_GENESIS)).rejects.toThrow(/disagree/);

    const down = fakeFetch((url) => (url.includes("b") ? { status: 503 } : { result: DEVNET_GENESIS }));
    const pool = new RpcPool(["http://a", "http://b"], { fetch: down.f, sleep: noSleep });
    await pool.verifyCluster();
    expect(pool.endpoints).toEqual(["http://a"]);
  });
  it("verifyCluster refuses an unknown cluster unless allowed", async () => {
    const { f } = fakeFetch(() => ({ result: LOCAL_GENESIS }));
    await expect(new RpcPool(["http://a"], { fetch: f, sleep: noSleep }).verifyCluster()).rejects.toThrow(ClusterError);
    expect((await new RpcPool(["http://a"], { fetch: f, sleep: noSleep }).verifyCluster(LOCAL_GENESIS)).kind).toBe("custom");
  });
});

describe("RPC retry and fallback", () => {
  it("retries 429/5xx with backoff, rotating to the fallback", async () => {
    let n = 0;
    const { f, calls } = fakeFetch(() => (++n <= 2 ? { status: n === 1 ? 429 : 502 } : { result: 42 }));
    const waits: number[] = [];
    const pool = new RpcPool(["http://a", "http://b"], { fetch: f, sleep: async (ms) => void waits.push(ms), baseDelayMs: 100 });
    expect(await pool.call("getBalance")).toBe(42);
    expect(calls.map((c) => c.url)).toEqual(["http://a", "http://b", "http://a"]);
    expect(waits).toEqual([100, 200]);
  });
  it("does not retry a failed preflight; the error carries the program error for decoding", async () => {
    const { f, calls } = fakeFetch(() => ({
      error: { code: -32002, message: "Transaction simulation failed", data: { err: { InstructionError: [0, { Custom: 6000 }] }, logs: ["Program log: x"] } },
    }));
    const pool = new RpcPool(["http://a"], { fetch: f, sleep: noSleep });
    const e = await pool.call("sendTransaction").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RpcError);
    expect((e as RpcError).cause).toEqual({ InstructionError: [0, { Custom: 6000 }] });
    expect(calls).toHaveLength(1);
  });
  it("gives up after the retry budget", async () => {
    const { f, calls } = fakeFetch(() => ({ status: 429 }));
    await expect(new RpcPool(["http://a"], { fetch: f, sleep: noSleep, retries: 3 }).call("getHealth")).rejects.toBeInstanceOf(RpcHttpError);
    expect(calls).toHaveLength(4);
  });
  it("classifies transient errors and caps backoff", () => {
    expect(isTransient(new RpcHttpError("u", 429))).toBe(true);
    expect(isTransient(new RpcHttpError("u", 503))).toBe(true);
    expect(isTransient(new RpcHttpError("u", 400))).toBe(false);
    expect(isTransient(new RpcError(-32005, "node unhealthy"))).toBe(true);
    expect(isTransient(new RpcError(-32002, "simulation failed"))).toBe(false);
    expect(isTransient(new TypeError("fetch failed"))).toBe(true);
    expect(backoffMs(10, 500, 8000)).toBe(8000);
    expect(backoffMs(0, 500, 8000, 3000)).toBe(3000);
  });
});

// --- setup decisions against real account bytes -----------------------------------------

const haveBinaries = existsSync(PATHS.sasSo) && existsSync(PATHS.gateSo);
const key = (b: number) => createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(b));

describe.skipIf(!haveBinaries)("idempotent setup decisions (real SAS + gate bytes in LiteSVM)", () => {
  let svm: LiteSVM;
  let admin: KeyPairSigner, publisher: KeyPairSigner, other: KeyPairSigner;
  let plan: Awaited<ReturnType<typeof planSetup>>;
  let config: Address;
  let want: WantConfig;
  const acct = (a: Address) => {
    const x = svm.getAccount(a);
    return x.exists ? { owner: x.programAddress, data: new Uint8Array(x.data) } : null;
  };
  const sendOk = async (ixs: Instruction[], payer: KeyPairSigner) => {
    const tx = await buildSignedTransaction(ixs, payer, [], { blockhash: svm.latestBlockhash(), lastValidBlockHeight: 1_000_000n });
    const res = svm.sendTransaction(tx);
    svm.expireBlockhash();
    if (res instanceof FailedTransactionMetadata) throw new Error(res.meta().logs().join("\n"));
  };

  beforeAll(async () => {
    svm = new LiteSVM();
    svm.addProgramFromFile(SAS_PROGRAM_ID, PATHS.sasSo);
    svm.addProgramFromFile(GATE_PROGRAM_ID, PATHS.gateSo);
    [admin, publisher, other] = await Promise.all([key(0x11), key(0x22), key(0x55)]);
    for (const k of [admin, publisher, other]) svm.airdrop(k.address, lamports(10_000_000_000n));
    await setUpgradeAuthority(svm, GATE_PROGRAM_ID, admin.address);
    plan = await planSetup(admin.address, publisher.address);
    config = await configPda();
    want = {
      admin: admin.address,
      credential: plan.credential,
      schema: plan.schema,
      expectedSigner: publisher.address,
      maxTier: GATE_POLICY.maxTier,
      requiredBitmap: GATE_POLICY.requiredBitmap,
      maxAgeSecs: GATE_POLICY.maxAgeSecs,
    };
  });

  it("nothing exists -> create all three", () => {
    expect(decideCredential(acct(plan.credential), { authority: admin.address, publisher: publisher.address })).toEqual({ action: "create" });
    expect(decideSchema(acct(plan.schema), { credential: plan.credential })).toEqual({ action: "create" });
    expect(decideConfig(acct(config), want)).toEqual({ action: "create" });
  });

  it("preflight: init_config only for the gate upgrade authority (§7)", async () => {
    const pd = await programDataPda(GATE_PROGRAM_ID);
    expect(await checkUpgradeAuthority(acct(GATE_PROGRAM_ID), acct(pd), admin.address)).toEqual([]);
    const [wrong] = await checkUpgradeAuthority(acct(GATE_PROGRAM_ID), acct(pd), other.address);
    expect(wrong).toMatch(new RegExp(`upgrade authority is ${admin.address}, but ADMIN_KEYPAIR is ${other.address}`));
    expect(wrong).toMatch(/set-upgrade-authority/);
    // The chain agrees: a non-authority init_config fails with Unauthorized (6007 = 0x1777).
    await expect(sendOk([await initConfigIx({ ...want, admin: other.address, config })], other)).rejects.toThrow(/0x1777/);
    expect(acct(config)).toBeNull();
    // Deployed --final: nobody can init.
    await setUpgradeAuthority(svm, GATE_PROGRAM_ID, null);
    expect((await checkUpgradeAuthority(acct(GATE_PROGRAM_ID), acct(pd), admin.address))[0]).toMatch(/--final/);
    await expect(sendOk([await initConfigIx({ ...want, config })], admin)).rejects.toThrow(/0x1777/);
    await setUpgradeAuthority(svm, GATE_PROGRAM_ID, admin.address);
    // Not deployed / non-upgradeable loader.
    expect(await checkUpgradeAuthority(null, null, admin.address)).toEqual([`gate ${GATE_PROGRAM_ID} is not deployed`]);
    expect((await checkUpgradeAuthority({ owner: SAS_PROGRAM_ID, data: new Uint8Array(36) }, null, admin.address))[0]).toMatch(/not the upgradeable loader/);
    expect((await checkUpgradeAuthority(acct(GATE_PROGRAM_ID), null, admin.address))[0]).toMatch(/ProgramData .* missing/);
  });

  it("after setup -> exists and matches (second run is a no-op)", async () => {
    await sendOk([plan.credentialIx], admin);
    await sendOk([plan.schemaIx], admin);
    await sendOk([await initConfigIx({ ...want, config })], admin);
    expect(decideCredential(acct(plan.credential), { authority: admin.address, publisher: publisher.address })).toEqual({ action: "exists", notes: [] });
    expect(decideSchema(acct(plan.schema), { credential: plan.credential })).toEqual({ action: "exists", notes: [] });
    expect(decideConfig(acct(config), want)).toEqual({ action: "exists" });
    const c = decodeConfig(acct(config)!.data);
    expect(c.expectedSigner).toBe(publisher.address);
    expect(c.maxAgeSecs).toBe(90n * 86400n);
  });

  it("credential: another publisher or another authority -> differs", () => {
    const d = decideCredential(acct(plan.credential), { authority: admin.address, publisher: other.address });
    expect(d.action).toBe("differs");
    expect(d.action === "differs" && d.problems[0]).toMatch(/do not include the publisher/);
    const a = decideCredential(acct(plan.credential), { authority: other.address, publisher: publisher.address });
    expect(a.action === "differs" && a.problems[0]).toMatch(/^authority/);
    expect(decideCredential({ owner: GATE_PROGRAM_ID, data: new Uint8Array(10) }, { authority: admin.address, publisher: publisher.address }).action).toBe("differs");
  });

  it("schema: bound to another credential or bad bytes -> differs", () => {
    expect(decideSchema(acct(plan.schema), { credential: other.address }).action).toBe("differs");
    expect(decideSchema({ owner: SAS_PROGRAM_ID, data: new Uint8Array(5) }, { credential: plan.credential }).action).toBe("differs");
    expect(SCHEMA_LAYOUT.length).toBe(11);
  });

  it("config: different policy/signer -> differs, fixable by our admin; foreign admin -> not fixable", () => {
    const d = decideConfig(acct(config), { ...want, expectedSigner: other.address, maxTier: 2 });
    expect(d).toMatchObject({ action: "differs", fixable: true, enclaveOn: false });
    expect(d.action === "differs" && d.problems.join("\n")).toMatch(/expected_signer.*\n.*max_tier is 3, expected 2/);
    expect(decideConfig(acct(config), { ...want, admin: other.address })).toMatchObject({ action: "differs", fixable: false });
    expect(decideConfig({ owner: SAS_PROGRAM_ID, data: new Uint8Array(CONFIG_LEN) }, want)).toMatchObject({ action: "differs", fixable: false });
    expect(decideConfig({ owner: GATE_PROGRAM_ID, data: new Uint8Array(100) }, want)).toMatchObject({ action: "differs", fixable: false });
  });

  it("config: enclave mode on -> differs; the --update path (update_config + set_enclave_policy(0)) fixes it", async () => {
    await sendOk([gateIx("update_config", { admin: admin.address, config }, {
      credential: plan.credential, schema: plan.schema, expected_signer: other.address, max_tier: 3, required_bitmap: 127, max_age_secs: GATE_POLICY.maxAgeSecs,
    })], admin);
    await sendOk([setEnclavePolicyIx({ admin: admin.address, config, mode: 1, measurement: new Uint8Array(48).fill(9) })], admin);
    const d = decideConfig(acct(config), want);
    expect(d).toMatchObject({ action: "differs", fixable: true, enclaveOn: true });
    await sendOk([
      gateIx("update_config", { admin: admin.address, config }, {
        credential: plan.credential, schema: plan.schema, expected_signer: publisher.address, max_tier: 3, required_bitmap: 127, max_age_secs: GATE_POLICY.maxAgeSecs,
      }),
      setEnclavePolicyIx({ admin: admin.address, config, mode: 0, measurement: new Uint8Array(48) }),
    ], admin);
    expect(decideConfig(acct(config), want)).toEqual({ action: "exists" });
  });

  it("credential --update path (change_authorized_signers) makes it match a new publisher", async () => {
    await sendOk([changeAuthorizedSignersIx({ payer: admin.address, authority: admin.address, credential: plan.credential, signers: [other.address] })], admin);
    expect(decideCredential(acct(plan.credential), { authority: admin.address, publisher: other.address })).toEqual({ action: "exists", notes: [] });
  });
});

// --- links.md -------------------------------------------------------------------------

const ADDR = {
  gate: GATE_PROGRAM_ID,
  sas: SAS_PROGRAM_ID,
  credential: "Cred111111111111111111111111111111111111111",
  schema: "Schema1111111111111111111111111111111111111",
  config: "Config1111111111111111111111111111111111111",
  attestation: "Attest1111111111111111111111111111111111111",
  admin: "Admin11111111111111111111111111111111111111",
  publisher: "Pub1111111111111111111111111111111111111111",
};
const SIG = "5".repeat(20) + "abcdefgh" + "9".repeat(60);

describe("links.md", () => {
  const base: LinksData = {
    cluster: { kind: "devnet", genesis: DEVNET_GENESIS },
    rpcUrl: DEFAULT_RPC_URL,
    generatedAt: "2026-11-28T00:00:00.000Z",
    codeHash: "abc123",
    assetId: "INQ-IN-2026-0001",
    addresses: ADDR,
    setupTxs: [{ label: "gate `init_config`", sig: SIG }],
    demoTxs: [
      { label: "PASS attestation published", sig: SIG },
      { label: "refused | AttestationMissing", sig: SIG },
    ],
  };

  it("devnet: every address and tx links to the devnet Explorer", () => {
    const md = renderLinksMd(base);
    expect(md).toMatch(/^## Program IDs and addresses \(devnet\)\n/);
    expect(md).toContain("## Explorer links");
    for (const a of Object.values(ADDR)) expect(md).toContain(`[\`${a}\`](https://explorer.solana.com/address/${a}?cluster=devnet)`);
    expect(md).toContain(`(https://explorer.solana.com/tx/${SIG}?cluster=devnet)`);
    expect(md).toContain("| PASS attestation published | [`55555555…99999999`]");
    expect(md).toContain("refused \\| AttestationMissing"); // pipes escaped in table cells
    expect(md).toContain("Setup:");
    expect(md).toContain("commit `abc123`");
    expect(md).not.toContain("customUrl");
  });
  it("custom cluster: links carry customUrl, no setup table when none was sent", () => {
    const md = renderLinksMd({ ...base, cluster: { kind: "custom", genesis: LOCAL_GENESIS }, rpcUrl: "http://127.0.0.1:8899", setupTxs: [] });
    expect(md).toContain("cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A8899");
    expect(md).not.toContain("cluster=devnet");
    expect(md).not.toContain("Setup:");
    expect(md).toContain(LOCAL_GENESIS);
  });
  it("url helpers", () => {
    expect(txUrl("S", base.cluster, "")).toBe("https://explorer.solana.com/tx/S?cluster=devnet");
    expect(addressUrl("A", base.cluster, "")).toBe("https://explorer.solana.com/address/A?cluster=devnet");
    expect(explorerCluster({ kind: "custom", genesis: "x" }, "http://h:1")).toBe("cluster=custom&customUrl=http%3A%2F%2Fh%3A1");
  });
});

// --- args, env and keys ---------------------------------------------------------------

const MODE_DEFAULTS = { rotate: false, publisherMode: false, allowPublicKey: false };

describe("devnet args and env", () => {
  it("parses setup/demo with defaults", () => {
    expect(parseDevnetArgs(["setup"])).toEqual({ command: "setup", update: false, apiPort: 8000, rpcUrls: [DEFAULT_RPC_URL], ...MODE_DEFAULTS });
    expect(parseDevnetArgs(["--", "demo", "--api-port", "8123"], { RPC_URL: "https://my.rpc", RPC_URL_FALLBACK: "https://fb.rpc" })).toEqual({
      command: "demo",
      update: false,
      apiPort: 8123,
      rpcUrls: ["https://my.rpc", "https://fb.rpc"],
      ...MODE_DEFAULTS,
    });
    expect(parseDevnetArgs(["setup", "--update", "--allow-cluster", LOCAL_GENESIS])).toMatchObject({ update: true, allowCluster: LOCAL_GENESIS });
    expect(parseDevnetArgs(["-h"])).toEqual({ help: true });
  });
  it("refuses bad commands, flags, genesis values and mainnet RPCs", () => {
    expect(() => parseDevnetArgs([])).toThrow(UsageError);
    expect(() => parseDevnetArgs(["deploy"])).toThrow(/setup or demo/);
    expect(() => parseDevnetArgs(["setup", "--mainnet"])).toThrow(UsageError);
    expect(() => parseDevnetArgs(["setup", "--allow-cluster", "nope!"])).toThrow(/base58/);
    expect(() => parseDevnetArgs(["setup", "--allow-cluster", MAINNET_GENESIS])).toThrow(/mainnet/);
    expect(() => parseDevnetArgs(["demo", "--update"])).toThrow(/only applies to setup/);
    expect(() => parseDevnetArgs(["setup", "--api-port", "1"])).toThrow(/only applies to demo/);
    expect(() => parseDevnetArgs(["demo", "--api-port", "x"])).toThrow(/api-port/);
    expect(() => parseDevnetArgs(["setup"], { RPC_URL: "https://api.mainnet-beta.solana.com" })).toThrow(/mainnet/);
  });

  it("missing key env vars -> one clear error naming each", () => {
    expect(() => keyPaths({ ADMIN_KEYPAIR: "/k/admin.json" })).toThrow(/missing PUBLISHER_KEYPAIR, CALLER_KEYPAIR: set each to the PATH/);
    expect(keyPaths({}, { ADMIN_KEYPAIR: "/a", PUBLISHER_KEYPAIR: "/p", CALLER_KEYPAIR: "/c" })).toEqual({ admin: "/a", publisher: "/p", caller: "/c" });
    expect(keyPaths({ ADMIN_KEYPAIR: "/shell" }, { ADMIN_KEYPAIR: "/file", PUBLISHER_KEYPAIR: "/p", CALLER_KEYPAIR: "/c" }).admin).toBe("/shell");
  });

  it("a bad key file error never contains the file's contents", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inquest-devnet-test-"));
    const secret = "[173,201,99,17,250,3,88,61,142,7";
    writeFileSync(join(dir, "admin.json"), secret);
    const write = (name: string, b: number) => writeFileSync(join(dir, name), JSON.stringify([...new Uint8Array(32).fill(b), ...new Uint8Array(32)]));
    write("publisher.json", 2);
    write("caller.json", 3);
    const paths = { admin: join(dir, "admin.json"), publisher: join(dir, "publisher.json"), caller: join(dir, "caller.json") };
    const e = (await loadRoleKeys(paths).catch((x: unknown) => x)) as Error;
    expect(e.message).toMatch(/^ADMIN_KEYPAIR: cannot load .*admin\.json: not a Solana CLI key file/);
    expect(e.message).not.toContain("173");
    expect(e.message).not.toContain(secret);
    const missing = (await loadRoleKeys({ ...paths, admin: join(dir, "nope.json") }).catch((x: unknown) => x)) as Error;
    expect(missing.message).toMatch(/file not found/);
    expect(keyLoadReason({ code: "EACCES" })).toBe("permission denied");
  });

  it(".devnet/env holds only non-secret keys", () => {
    const vals = Object.fromEntries(DEVNET_ENV_KEYS.filter((k) => k !== "RPC_URL_FALLBACK").map((k) => [k, `v_${k.toLowerCase()}`]));
    const text = formatDevnetEnv(vals);
    expect(text).toMatch(/^# INQUEST devnet settings/);
    expect(text).not.toMatch(/API_KEY|PACK_SECRET/);
    expect(() => formatDevnetEnv({ ...vals, API_KEY: "x" } as never)).toThrow(/unexpected keys.*API_KEY/);
    expect(() => formatDevnetEnv({ ...vals, SAS_SCHEMA: "" })).toThrow(/needs SAS_SCHEMA/);
    const dir = mkdtempSync(join(tmpdir(), "inquest-devnet-env-"));
    expect(() => readDevnetEnv(join(dir, "env"))).toThrow(/pnpm devnet:setup/);
    writeFileSync(join(dir, "env"), text);
    expect(readDevnetEnv(join(dir, "env"))).toEqual(vals);
  });

  it("key paths in .devnet/env are absolute, so web/ (INQUEST_ENV_FILE) resolves the same files", () => {
    expect(portableKeyPath("keys/admin.json", "/repo")).toBe("/repo/keys/admin.json");
    expect(portableKeyPath("./k.json", "/repo")).toBe("/repo/k.json");
    expect(portableKeyPath("/abs/k.json", "/repo")).toBe("/abs/k.json");
    expect(portableKeyPath("~/.config/inquest/admin.json", "/repo")).toBe("~/.config/inquest/admin.json");
  });

  it(".devnet/env names every chain-mode variable the web UI reads (web/.env.example)", () => {
    const example = readFileSync(new URL("../../web/.env.example", import.meta.url), "utf8");
    const webChainKeys = ["RPC_URL", "SAS_CREDENTIAL", "SAS_SCHEMA", "GATE_PROGRAM_ID", "PUBLISHER_KEYPAIR", "CALLER_KEYPAIR"];
    for (const k of webChainKeys) {
      expect(example, `web/.env.example lost ${k}`).toMatch(new RegExp(`^${k}=`, "m"));
      expect(DEVNET_ENV_KEYS as readonly string[]).toContain(k);
    }
    // The web's own API key never comes from .devnet/env; the hint says so.
    expect(DEVNET_ENV_KEYS as readonly string[]).not.toContain("API_KEY");
    expect(WEB_DEVNET_HINT).toMatch(/CHAIN_MODE=chain/);
    expect(WEB_DEVNET_HINT).toMatch(/INQUEST_ENV_FILE=\.\.\/\.devnet\/env/);
    expect(WEB_DEVNET_HINT).toMatch(/API_KEY=/);
  });

  it("formats SOL", () => {
    expect(formatSol(3_500_000_000n)).toBe("3.5000 SOL");
    expect(formatSol(20_000_000n)).toBe("0.0200 SOL");
  });
});
