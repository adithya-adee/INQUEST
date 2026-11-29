import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AccountRole,
  createKeyPairSignerFromPrivateKeyBytes,
  decompileTransactionMessage,
  getBase58Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  getTransactionDecoder,
  type Address,
  type Base64EncodedWireTransaction,
  type Blockhash,
  type Instruction,
  type KeyPairSigner,
  type Signature,
} from "@solana/kit";
import { GATE_PROGRAM_ID, SAS_PROGRAM_ID, configPda, credentialAddress, schemaAddress } from "@inquest/publisher";
import { REQUIRE_VERIFIED_DISCRIMINATOR } from "@inquest/cli";
import { ConfirmTimeout, RealChainAdapter } from "@/lib/server/chain/real";
import { RpcError, kitRpc, rpcHost, scrubUrls, type ChainRpc, type SignatureStatus } from "@/lib/server/chain/rpc";
import { GateFailure, simulateRequireVerified } from "@/lib/server/chain/simulated";
import { SimulatedSas } from "@/lib/server/chain/sim-sas";
import {
  chainSettings,
  clusterOf,
  enclaveSettings,
  explorerQuery,
  parseEnvFile,
  serverEnv,
  webConfig,
  type EnclaveSettings,
  type WebConfig,
} from "@/lib/server/config";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));
const REPORTS: Record<string, unknown> = {
  pass: fixture("report_collectible_pass.json"),
  fail: fixture("report_collectible_fail_c03.json"),
};
const ASSET = "INQ-CL-2026-0001";
const NOW = 1795824000 + 3600;
const cfg: WebConfig = { evidenceApiUrl: "http://api.test", apiKey: "k", chain: "chain", publish: "direct", state: "memory", repoRoot: "." };

const apiFetch = (async (url: string | URL) => {
  const id = /\/packs\/([^/]+)\/report$/.exec(String(url))?.[1] ?? "";
  // A real API returns the report of the pack asked for; the publisher refuses any other pack_id.
  return REPORTS[id] ? Response.json({ ...(REPORTS[id] as object), pack_id: id }) : new Response("{}", { status: 404 });
}) as typeof fetch;

interface Sent {
  skipPreflight: boolean;
  feePayer: Address;
  instructions: readonly Instruction[];
  signature: Signature;
}

/**
 * A fake cluster behind the ChainRpc seam. Sent transactions are decoded from their wire
 * bytes; SAS instructions run on an in-memory SAS, gate instructions run require_verified's
 * checks. `override` forces the status of the next transaction.
 */
class FakeCluster implements ChainRpc {
  readonly sas = new SimulatedSas();
  readonly sent: Sent[] = [];
  private readonly statuses = new Map<string, SignatureStatus>();
  override: SignatureStatus | "never" | null = null;

  constructor(private readonly gateCtx: { publisher: Address; credential: Address; schema: Address; gate: Address }) {}

  /** Accounts outside SAS, e.g. the gate's Config. */
  readonly extra = new Map<string, { owner: Address; data: Uint8Array }>();

  getAccount(a: Address) {
    const x = this.extra.get(a);
    return x ? Promise.resolve(x) : this.sas.getAccount(a);
  }

  async latestBlockhash() {
    return { blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 100n };
  }

  async send(wire: Base64EncodedWireTransaction, { skipPreflight }: { skipPreflight: boolean }): Promise<Signature> {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
    const msg = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(tx.messageBytes));
    const feePayer = msg.feePayer.address;
    const sigBytes = tx.signatures[feePayer];
    if (!sigBytes) throw new Error("fee payer did not sign");
    const signature = getBase58Decoder().decode(sigBytes) as Signature;
    this.sent.push({ skipPreflight, feePayer, instructions: msg.instructions, signature });

    if (this.override === "never") return signature;
    if (this.override) {
      this.statuses.set(signature, this.override);
      return signature;
    }
    let err: unknown = null;
    try {
      for (const ix of msg.instructions) {
        if (ix.programAddress === SAS_PROGRAM_ID) await this.sas.send([ix]);
        else if (ix.programAddress === this.gateCtx.gate) {
          const data = ix.data ?? new Uint8Array();
          const len = new DataView(data.buffer, data.byteOffset + 8, 4).getUint32(0, true);
          const assetId = new TextDecoder().decode(data.subarray(12, 12 + len));
          await simulateRequireVerified(this.sas, this.gateCtx, assetId, NOW);
        }
      }
    } catch (e) {
      if (!(e instanceof GateFailure)) throw e;
      err = { InstructionError: [0, { Custom: e.code }] };
    }
    this.statuses.set(signature, { err, confirmationStatus: "confirmed" });
    return signature;
  }

  async status(sig: Signature) {
    return this.statuses.get(sig) ?? null;
  }
}

let keys: Promise<{ publisher: KeyPairSigner; caller: KeyPairSigner; credential: Address; schema: Address }> | undefined;
const getKeys = () =>
  (keys ??= (async () => {
    const publisher = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(3));
    const caller = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(4));
    const admin = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(5));
    const credential = await credentialAddress(admin.address);
    return { publisher, caller, credential, schema: await schemaAddress(credential) };
  })());

async function setup(
  opts: { enclave?: EnclaveSettings; enclaveRecord?: string; fetch?: typeof fetch; publisher?: () => Promise<KeyPairSigner> } = {},
) {
  const k = await getKeys();
  const cluster = new FakeCluster({ publisher: k.publisher.address, credential: k.credential, schema: k.schema, gate: GATE_PROGRAM_ID });
  const adapter = new RealChainAdapter(
    cfg,
    { rpcUrl: "http://localhost:8899", cluster: "localnet", credential: k.credential, schema: k.schema, gate: undefined, enclaveRecord: opts.enclaveRecord },
    {
      rpc: cluster,
      publisher: opts.publisher ?? (async () => k.publisher),
      caller: async () => k.caller,
      fetch: opts.fetch ?? apiFetch,
      ...(opts.enclave ? { enclave: opts.enclave } : {}),
      pollMs: 1,
      timeoutMs: 20,
      sleep: async () => {},
    },
  );
  return { adapter, cluster, k };
}

describe("chain adapter: publish (fetchReport + reconcile over RPC)", () => {
  it("creates the attestation in one transaction signed by the publisher, with preflight", async () => {
    const { adapter, cluster, k } = await setup();
    const r = await adapter.publish("pass");
    expect(r).toMatchObject({ mode: "chain", action: "create", assetId: ASSET });
    expect(r.signatures).toHaveLength(1);
    const [tx] = cluster.sent;
    expect(tx).toMatchObject({ skipPreflight: false, feePayer: k.publisher.address, signature: r.signatures[0] });
    expect(tx?.instructions.map((i) => [i.programAddress, i.data?.[0]])).toEqual([[SAS_PROGRAM_ID, 6]]);
    expect(await adapter.getAttestation(ASSET)).toMatchObject({ mode: "chain", overall: "PASS", tier: 3, address: r.attestation });
  });

  it("sends nothing when the attestation is already current", async () => {
    const { adapter, cluster } = await setup();
    await adapter.publish("pass");
    expect((await adapter.publish("pass")).action).toBe("unchanged");
    expect(cluster.sent).toHaveLength(1);
  });

  it("revokes on a FAIL report, then no-ops", async () => {
    const { adapter, cluster } = await setup();
    await adapter.publish("pass");
    const r = await adapter.publish("fail");
    expect(r.action).toBe("revoke");
    expect(cluster.sent[1]?.instructions.map((i) => i.data?.[0])).toEqual([7]);
    expect(await adapter.getAttestation(ASSET)).toBeNull();
    expect((await adapter.publish("fail")).action).toBe("noop");
  });

  it("fails loudly when the publish transaction fails on chain", async () => {
    const { adapter, cluster } = await setup();
    cluster.override = { err: { InstructionError: [0, { Custom: 1n }] }, confirmationStatus: "confirmed" };
    await expect(adapter.publish("pass")).rejects.toThrow(/publish transaction .* failed: .*"Custom":"1"/);
  });
});

describe("chain adapter: checkGate (require_verified, skipPreflight)", () => {
  it("allows a published PASS and returns the signature", async () => {
    const { adapter, cluster, k } = await setup();
    await adapter.publish("pass");
    const r = await adapter.checkGate(ASSET);
    expect(r).toMatchObject({ mode: "chain", ok: true, program: GATE_PROGRAM_ID });
    const tx = cluster.sent.at(-1);
    expect(tx).toMatchObject({ skipPreflight: true, feePayer: k.caller.address, signature: r.signature });
    expect(tx?.instructions[0]?.programAddress).toBe(GATE_PROGRAM_ID);
    expect(Array.from(tx?.instructions[0]?.data?.subarray(0, 8) ?? [])).toEqual(Array.from(REQUIRE_VERIFIED_DISCRIMINATOR));
  });

  it("passes only config and attestation when no EnclaveRecord is configured", async () => {
    const { adapter, cluster } = await setup();
    await adapter.publish("pass");
    await adapter.checkGate(ASSET);
    expect(cluster.sent.at(-1)?.instructions[0]?.accounts).toHaveLength(2);
  });

  it("appends ENCLAVE_RECORD as remaining_accounts[0] (read-only) for an enclave-policy gate", async () => {
    const record = SAS_PROGRAM_ID as string; // any valid address stands in for the EnclaveRecord PDA
    const { adapter, cluster } = await setup({ enclaveRecord: record });
    await adapter.publish("pass");
    await adapter.checkGate(ASSET);
    const accounts = cluster.sent.at(-1)?.instructions[0]?.accounts ?? [];
    expect(accounts).toHaveLength(3);
    expect(accounts[2]).toMatchObject({ address: record, role: AccountRole.READONLY });
  });

  /** A 215-byte gate Config (contract §6) with expected_signer and enclave_mode set. */
  async function plantConfig(cluster: FakeCluster, gate: Address, signer: Address, mode: number) {
    const data = new Uint8Array(215);
    data.set(getAddressEncoder().encode(signer), 106);
    data[151] = mode;
    cluster.extra.set(await configPda(gate), { owner: gate, data });
  }

  it("enclave_mode 1 on chain: appends PDA(gate, [enclave, expected_signer]), whatever ENCLAVE_RECORD says", async () => {
    const { adapter, cluster } = await setup({ enclaveRecord: SAS_PROGRAM_ID as string });
    const signer = (await getKeys()).publisher.address;
    await plantConfig(cluster, GATE_PROGRAM_ID, signer, 1);
    await adapter.publish("pass");
    await adapter.checkGate(ASSET);
    const [want] = await getProgramDerivedAddress({ programAddress: GATE_PROGRAM_ID, seeds: [new TextEncoder().encode("enclave"), getAddressEncoder().encode(signer)] });
    const accounts = cluster.sent.at(-1)?.instructions[0]?.accounts ?? [];
    expect(accounts).toHaveLength(3);
    expect(accounts[2]).toMatchObject({ address: want, role: AccountRole.READONLY });
  });

  it("enclave_mode 0 on chain: no remaining account, even with ENCLAVE_RECORD set", async () => {
    const { adapter, cluster } = await setup({ enclaveRecord: SAS_PROGRAM_ID as string });
    await plantConfig(cluster, GATE_PROGRAM_ID, (await getKeys()).publisher.address, 0);
    await adapter.publish("pass");
    expect(await adapter.checkGate(ASSET)).toMatchObject({ ok: true });
    expect(cluster.sent.at(-1)?.instructions[0]?.accounts).toHaveLength(2);
  });

  it("lands a refused purchase as a failed transaction: AttestationMissing with a signature", async () => {
    const { adapter, cluster } = await setup();
    await adapter.publish("pass");
    await adapter.publish("fail");
    const r = await adapter.checkGate(ASSET);
    expect(r).toMatchObject({ ok: false, error: "AttestationMissing", code: 6000 });
    expect(r.signature).toBe(cluster.sent.at(-1)?.signature);
    expect(cluster.sent.at(-1)?.skipPreflight).toBe(true);
  });

  it.each([
    [6003, "Expired"],
    [6006, "ChecksNotPassed"],
    [6099, "Custom error 6099"],
  ])("maps custom error %i to %s", async (code, name) => {
    const { adapter, cluster } = await setup();
    cluster.override = { err: { InstructionError: [0, { Custom: code }] }, confirmationStatus: "confirmed" };
    expect(await adapter.checkGate(ASSET)).toMatchObject({ ok: false, code, error: name });
  });

  it("throws on a failure that isn't a gate error", async () => {
    const { adapter, cluster } = await setup();
    cluster.override = { err: "InsufficientFundsForFee", confirmationStatus: null };
    await expect(adapter.checkGate(ASSET)).rejects.toThrow(/without a gate error/);
  });

  it("times out when the transaction never confirms", async () => {
    const { adapter, cluster } = await setup();
    cluster.override = "never";
    await expect(adapter.checkGate(ASSET)).rejects.toBeInstanceOf(ConfirmTimeout);
  });

  it("refuses an invalid asset id without sending", async () => {
    const { adapter, cluster } = await setup();
    expect(await adapter.checkGate("bad id")).toMatchObject({ ok: false, error: "InvalidAssetId", code: 6009, signature: null });
    expect(cluster.sent).toHaveLength(0);
  });
});

describe("enclave publish (PUBLISH_MODE=enclave)", () => {
  const ENCLAVE: EnclaveSettings = { url: "http://127.0.0.1:8090", token: "tok-123" };
  const PACK = "pk_" + "ab".repeat(16);
  const noPublisherKey = async (): Promise<KeyPairSigner> => {
    throw new Error("PUBLISHER_KEYPAIR must not be loaded in enclave mode");
  };

  /** A fake enclave: records requests, answers with `reply`. Everything else 404s. */
  function enclave(reply: (body: { pack_id: string }) => Response) {
    const calls: { url: string; method: string; auth: string | null; body: { pack_id: string } }[] = [];
    const fn = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u !== `${ENCLAVE.url}/publish`) return new Response("{}", { status: 404 });
      const body = JSON.parse(String(init?.body)) as { pack_id: string };
      calls.push({ url: u, method: init?.method ?? "GET", auth: new Headers(init?.headers).get("authorization"), body });
      return reply(body);
    }) as typeof fetch;
    return { fn, calls };
  }
  const line = (over: Record<string, unknown> = {}) => (b: { pack_id: string }) =>
    Response.json({ pack_id: b.pack_id, action: "create", signatures: ["sig1"], asset_id: ASSET, attestation: "Att1", ...over });

  it("POSTs {pack_id} with the bearer token and maps the enclave's reply", async () => {
    const e = enclave(line());
    const { adapter, cluster } = await setup({ enclave: ENCLAVE, fetch: e.fn, publisher: noPublisherKey });
    const r = await adapter.publish(PACK);
    expect(r).toEqual({ mode: "chain", assetId: ASSET, action: "create", attestation: "Att1", signatures: ["sig1"] });
    expect(e.calls).toEqual([{ url: `${ENCLAVE.url}/publish`, method: "POST", auth: "Bearer tok-123", body: { pack_id: PACK } }]);
    // The web server neither pulled the report nor sent a transaction: the enclave did both.
    expect(cluster.sent).toHaveLength(0);
  });

  it.each(["create", "refresh", "revoke", "noop", "unchanged"])("passes action %s through", async (action) => {
    const { adapter } = await setup({ enclave: ENCLAVE, fetch: enclave(line({ action })).fn, publisher: noPublisherKey });
    expect((await adapter.publish(PACK)).action).toBe(action);
  });

  it("names a rejected token (401)", async () => {
    const e = enclave(() => Response.json({ error: "unauthorized" }, { status: 401 }));
    const { adapter } = await setup({ enclave: ENCLAVE, fetch: e.fn, publisher: noPublisherKey });
    await expect(adapter.publish(PACK)).rejects.toThrow(/refused ENCLAVE_PUBLISH_TOKEN/);
  });

  it("surfaces the enclave's error line (502)", async () => {
    const e = enclave((b) => Response.json({ pack_id: b.pack_id, action: "error", signatures: [], error: "report is not final" }, { status: 502 }));
    const { adapter } = await setup({ enclave: ENCLAVE, fetch: e.fn, publisher: noPublisherKey });
    await expect(adapter.publish(PACK)).rejects.toThrow(/Enclave publish failed \(502\): report is not final/);
  });

  it("says when the enclave is not running", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const { adapter } = await setup({ enclave: ENCLAVE, fetch: down, publisher: noPublisherKey });
    await expect(adapter.publish(PACK)).rejects.toThrow(/enclave at http:\/\/127\.0\.0\.1:8090 didn't answer/);
  });

  it("refuses a reply for another pack, or an unknown action", async () => {
    const other = await setup({ enclave: ENCLAVE, fetch: enclave(line({ pack_id: "pk_other" })).fn, publisher: noPublisherKey });
    await expect(other.adapter.publish(PACK)).rejects.toThrow(/answered for pack pk_other/);
    const odd = await setup({ enclave: ENCLAVE, fetch: enclave(line({ action: "launch" })).fn, publisher: noPublisherKey });
    await expect(odd.adapter.publish(PACK)).rejects.toThrow(/Unexpected enclave reply/);
  });

  it("direct publish (the fallback mode) is unchanged: this server signs with PUBLISHER_KEYPAIR", async () => {
    const { adapter, cluster, k } = await setup();
    const r = await adapter.publish("pass");
    expect(r.action).toBe("create");
    expect(cluster.sent[0]?.feePayer).toBe(k.publisher.address);
  });
});

describe("chain configuration", () => {
  it("CHAIN_MODE is simulated (default) or chain; the old devnet value says it was renamed", () => {
    expect(webConfig({}).chain).toBe("simulated");
    expect(webConfig({ CHAIN_MODE: "chain" }).chain).toBe("chain");
    expect(() => webConfig({ CHAIN_MODE: "devnet" })).toThrow(/renamed to CHAIN_MODE=chain/);
    expect(() => webConfig({ CHAIN_MODE: "mainnet" })).toThrow(/CHAIN_MODE must be/);
  });

  it("PUBLISH_MODE is direct (default) or enclave, and enclave needs chain mode", () => {
    expect(webConfig({ CHAIN_MODE: "chain" }).publish).toBe("direct");
    expect(webConfig({ CHAIN_MODE: "chain", PUBLISH_MODE: "enclave" }).publish).toBe("enclave");
    expect(() => webConfig({ CHAIN_MODE: "chain", PUBLISH_MODE: "tee" })).toThrow(/PUBLISH_MODE must be/);
    expect(() => webConfig({ PUBLISH_MODE: "enclave" })).toThrow(/needs CHAIN_MODE=chain/);
  });

  it("enclave settings need ENCLAVE_URL and ENCLAVE_PUBLISH_TOKEN", () => {
    expect(enclaveSettings({ ENCLAVE_URL: "http://127.0.0.1:8090/", ENCLAVE_PUBLISH_TOKEN: "t" })).toEqual({ url: "http://127.0.0.1:8090", token: "t" });
    expect(() => enclaveSettings({ ENCLAVE_PUBLISH_TOKEN: "t" })).toThrow(/needs ENCLAVE_URL/);
    expect(() => enclaveSettings({ ENCLAVE_URL: "http://127.0.0.1:8090" })).toThrow(/needs ENCLAVE_PUBLISH_TOKEN/);
    expect(() => enclaveSettings({ ENCLAVE_URL: "nope", ENCLAVE_PUBLISH_TOKEN: "t" })).toThrow(/not a valid URL/);
  });

  it("RPC_URL decides the cluster: this machine is localnet, anything else devnet", () => {
    expect(clusterOf("http://127.0.0.1:8899")).toBe("localnet");
    expect(clusterOf("http://localhost:8899")).toBe("localnet");
    expect(clusterOf("https://api.devnet.solana.com")).toBe("devnet");
    expect(() => clusterOf("not a url")).toThrow(/RPC_URL is not a valid URL/);
    const base = { SAS_CREDENTIAL: "c", SAS_SCHEMA: "s" };
    expect(chainSettings({ ...base, RPC_URL: "http://127.0.0.1:8899" }).cluster).toBe("localnet");
    expect(chainSettings({ ...base, RPC_URL: "https://api.devnet.solana.com" }).cluster).toBe("devnet");
    expect(() => chainSettings(base)).toThrow(/CHAIN_MODE=chain needs RPC_URL/);
  });

  it("RPC errors name the host only, never a provider API key", async () => {
    const key = "0000aaaa-secret-key";
    expect(() => clusterOf(`not a url ${key}`)).toThrow(/RPC_URL is not a valid URL/);
    expect(() => clusterOf(`not a url ${key}`)).not.toThrow(new RegExp(key));
    expect(rpcHost(`https://devnet.example-rpc.com/?api-key=${key}`)).toBe("devnet.example-rpc.com");
    expect(scrubUrls(`request to https://devnet.example-rpc.com/v1/${key}?api-key=${key} failed`)).toBe(
      "request to https://devnet.example-rpc.com/… failed",
    );
    // Real client against an unroutable URL with a key: the thrown message must not carry the key.
    const rpc = kitRpc(`http://127.0.0.1:9/?api-key=${key}`);
    const err = await rpc.latestBlockhash().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RpcError);
    expect((err as Error).message).toMatch(/The Solana RPC at 127\.0\.0\.1:9 didn't answer/);
    expect((err as Error).message).not.toContain(key);
  });

  it("INQUEST_ENV_FILE (pnpm local:up's .localnet/env) overrides the process env", () => {
    const file = [
      "# INQUEST local stack (pnpm local:up).",
      "RPC_URL=http://127.0.0.1:8899",
      "SAS_CREDENTIAL=Cred111",
      "API_KEY=fresh",
      "PUBLISHER_KEYPAIR='/home/me/.localnet/keys/publisher.json'",
      "",
    ].join("\n");
    const env = serverEnv({ INQUEST_ENV_FILE: "../.localnet/env", API_KEY: "stale", CHAIN_MODE: "chain" }, () => file);
    expect(env).toMatchObject({ RPC_URL: "http://127.0.0.1:8899", SAS_CREDENTIAL: "Cred111", API_KEY: "fresh", CHAIN_MODE: "chain" });
    expect(env.PUBLISHER_KEYPAIR).toBe("/home/me/.localnet/keys/publisher.json");
    // Without the variable the process env is used as is.
    expect(serverEnv({ API_KEY: "x" }, () => { throw new Error("not read"); })).toEqual({ API_KEY: "x" });
  });

  it("INQUEST_ENV_FILE that can't be read or parsed is a clear error", () => {
    const missing = () => {
      throw new Error("ENOENT");
    };
    expect(() => serverEnv({ INQUEST_ENV_FILE: "../.localnet/env" }, missing)).toThrow(/Run `pnpm local:up` first/);
    expect(() => serverEnv({ INQUEST_ENV_FILE: "x" }, () => "not an assignment")).toThrow(/line 1: expected KEY=value/);
    expect(parseEnvFile("A=1\r\nB='two words'\n")).toEqual({ A: "1", B: "two words" });
  });

  it("kitRpc refuses mainnet", () => {
    expect(() => kitRpc("https://api.mainnet-beta.solana.com")).toThrow(/mainnet/);
    expect(() => kitRpc("https://api.devnet.solana.com")).not.toThrow();
  });

  it("names the RPC when it is unreachable", async () => {
    const rpc = kitRpc("http://127.0.0.1:1");
    const err = await rpc.latestBlockhash().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect((err as Error).message).toContain("The Solana RPC at 127.0.0.1:1 didn't answer");
  });

  it("explorer links use devnet, or the custom-cluster URL for a local validator", () => {
    expect(explorerQuery({ RPC_URL: "https://api.devnet.solana.com" })).toBe("cluster=devnet");
    expect(explorerQuery({ RPC_URL: "http://127.0.0.1:8899" })).toBe("cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A8899");
    expect(explorerQuery({ RPC_URL: "http://localhost:8899" })).toBe("cluster=custom&customUrl=http%3A%2F%2Flocalhost%3A8899");
    expect(explorerQuery({})).toBe("cluster=devnet");
  });
});
