// Devnet attestation source (contract §3-5), with an injected RPC. No network.
import { afterEach, describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { encodeAttestationData, fromHex, toHex, vec, concatBytes, type AttestationFields } from "@inquest/publisher";
import { DevnetSource, jsonRpcGetAccountInfo, type GetAccountInfo, type RpcAccount } from "../src/replay/devnet.js";
import { SourceError } from "../src/replay/source.js";
import { main, type CliDeps } from "../src/cli.js";
import type { GitProbe } from "../src/config.js";
import { replay, type ReplayResult } from "../src/replay/replay.js";
import type { Attestation, AttestationSource } from "../src/replay/source.js";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const vector = JSON.parse(readFileSync(`${REPO}fixtures/vectors/attestation.json`, "utf8"));
const reportPass = JSON.parse(readFileSync(`${REPO}fixtures/report_pass.json`, "utf8"));
const ASSET = vector.derivation.asset_id as string; // INQ-IN-2026-0001
const SAS = vector.programs.sas as string;
const ACCOUNT = fromHex(vector.account_hex);
const ENV = {
  RPC_URL: "https://api.devnet.solana.com",
  SAS_CREDENTIAL: vector.derivation.credential,
  SAS_SCHEMA: vector.derivation.schema,
};

/** Fixture account with its `data` replaced (contract §5: 97-byte header, data, 72-byte tail). */
function accountWith(data: Uint8Array): Uint8Array {
  return concatBytes([ACCOUNT.slice(0, 97), vec(data), ACCOUNT.slice(ACCOUNT.length - 72)]);
}
function fixtureFields(): AttestationFields {
  const f = vector.fields;
  return {
    overall: f.overall, tier: f.tier, checks_bitmap: f.checks_bitmap, nav_total_minor: BigInt(f.nav_total_minor),
    as_of: BigInt(f.as_of), evidence_root: fromHex(f.evidence_root_hex), inputs_hash: fromHex(f.inputs_hash_hex),
    asset_id: f.asset_id, code_hash: f.code_hash, nav_currency: f.nav_currency, method_version: f.method_version,
  };
}

function rpc(account: RpcAccount | null = { owner: SAS, data: ACCOUNT }) {
  const calls: { url: string; address: string }[] = [];
  const fn: GetAccountInfo = async (url, address) => {
    calls.push({ url, address });
    return account;
  };
  return { fn, calls };
}
const failing: GetAccountInfo = async () => {
  throw new Error("ECONNREFUSED");
};
const source = (getAccountInfo: GetAccountInfo, env: NodeJS.ProcessEnv = ENV) => new DevnetSource({ env, getAccountInfo });

async function sourceError(p: Promise<unknown>): Promise<string> {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(SourceError);
  return (e as Error).message;
}

describe("DevnetSource", () => {
  it("reads the fixture attestation at the gate-derived address", async () => {
    const r = rpc();
    const att = await source(r.fn).fetch(ASSET);
    expect(r.calls).toEqual([{ url: ENV.RPC_URL, address: vector.derivation.attestation }]);
    expect(att).toEqual({
      asset_id: ASSET,
      overall: "PASS",
      tier: vector.fields.tier,
      nav_total_minor: BigInt(vector.fields.nav_total_minor),
      inputs_hash: vector.fields.inputs_hash_hex,
      evidence_root: vector.fields.evidence_root_hex,
      code_hash: vector.fields.code_hash,
      expires_at: BigInt(vector.expiry),
    });
  });

  it.each([[2, "FAIL"], [3, "REVIEW"]] as const)("maps overall %i to %s", async (code, name) => {
    const data = encodeAttestationData({ ...fixtureFields(), overall: code });
    expect((await source(rpc({ owner: SAS, data: accountWith(data) }).fn).fetch(ASSET)).overall).toBe(name);
  });

  it("uses RPC_URL_FALLBACK when the primary throws", async () => {
    const r = rpc();
    const calls: string[] = [];
    const fn: GetAccountInfo = (url, a) => (calls.push(url), url === ENV.RPC_URL ? failing(url, a) : r.fn(url, a));
    const att = await source(fn, { ...ENV, RPC_URL_FALLBACK: "http://127.0.0.1:8899" }).fetch(ASSET);
    expect(calls).toEqual([ENV.RPC_URL, "http://127.0.0.1:8899"]);
    expect(att.asset_id).toBe(ASSET);
  });

  it("does not fall back on a missing account (that is an answer, not an outage)", async () => {
    const r = rpc(null);
    const msg = await sourceError(source(r.fn, { ...ENV, RPC_URL_FALLBACK: "http://127.0.0.1:8899" }).fetch(ASSET));
    expect(msg).toMatch(/no attestation \(missing or revoked\)/);
    expect(r.calls).toHaveLength(1);
  });

  it("both RPCs down: SourceError naming the variables, not the URLs", async () => {
    const msg = await sourceError(source(failing, { ...ENV, RPC_URL: "https://devnet.example/?api-key=SECRETKEY", RPC_URL_FALLBACK: "http://127.0.0.1:8899" }).fetch(ASSET));
    expect(msg).toMatch(/RPC_URL: ECONNREFUSED; RPC_URL_FALLBACK: ECONNREFUSED/);
    expect(msg).not.toContain("SECRETKEY");
  });

  it.each([
    ["missing account", null, /no attestation \(missing or revoked\)/],
    ["closed account (no data)", { owner: "11111111111111111111111111111111", data: new Uint8Array() }, /no attestation \(missing or revoked\)/],
    ["wrong owner", { owner: "11111111111111111111111111111111", data: ACCOUNT }, /not the SAS program/],
    ["truncated account", { owner: SAS, data: ACCOUNT.slice(0, ACCOUNT.length - 1) }, /not a valid inquest-asset v1 attestation/],
    ["trailing byte", { owner: SAS, data: concatBytes([ACCOUNT, Uint8Array.of(0)]) }, /not a valid inquest-asset v1 attestation/],
    ["wrong discriminator", { owner: SAS, data: concatBytes([Uint8Array.of(1), ACCOUNT.slice(1)]) }, /discriminator/],
    // inputs_hash length prefix 32 -> 31 and one byte dropped: well-formed SAS bytes, invalid schema data.
    ["31-byte inputs_hash", { owner: SAS, data: accountWith(fromHex(vector.data_hex.replace("20000000202122", "1f000000202122").replace(/3e3f/, "3e"))) }, /not a valid inquest-asset v1 attestation/],
  ] as const)("%s -> SourceError", async (_, account, re) => {
    expect(await sourceError(source(rpc(account as RpcAccount | null).fn).fetch(ASSET))).toMatch(re);
  });

  it("credential or schema other than configured -> SourceError", async () => {
    const other = vector.keys.admin as string; // a valid address that is neither
    expect(await sourceError(source(rpc().fn, { ...ENV, SAS_CREDENTIAL: other }).fetch(ASSET))).toMatch(/has credential .* expected SAS_CREDENTIAL/);
    expect(await sourceError(source(rpc().fn, { ...ENV, SAS_SCHEMA: other }).fetch(ASSET))).toMatch(/has schema .* expected SAS_SCHEMA/);
  });

  it("an attestation for another asset (nonce) -> SourceError", async () => {
    // Same bytes served for a different asset: the nonce is that asset's PDA, not this one's.
    expect(await sourceError(source(rpc().fn).fetch("INQ-IN-2026-9999"))).toMatch(/has nonce .* expected asset PDA/);
  });

  it.each([
    ["RPC_URL", { ...ENV, RPC_URL: "" }],
    ["SAS_CREDENTIAL", { ...ENV, SAS_CREDENTIAL: undefined }],
    ["SAS_SCHEMA", { RPC_URL: ENV.RPC_URL, SAS_CREDENTIAL: ENV.SAS_CREDENTIAL }],
  ])("missing %s -> SourceError, no RPC call", async (name, env) => {
    const r = rpc();
    expect(await sourceError(source(r.fn, env).fetch(ASSET))).toMatch(new RegExp(`needs .*${name}`));
    expect(r.calls).toEqual([]);
  });

  it("invalid SAS_CREDENTIAL or asset_id -> SourceError", async () => {
    expect(await sourceError(source(rpc().fn, { ...ENV, SAS_CREDENTIAL: "not-an-address" }).fetch(ASSET))).toMatch(/cannot derive/);
    expect(await sourceError(source(rpc().fn).fetch("inq-lowercase"))).toMatch(/cannot derive/);
  });

  it.each([
    ["RPC_URL", { ...ENV, RPC_URL: "https://api.mainnet-beta.solana.com" }],
    ["RPC_URL_FALLBACK", { ...ENV, RPC_URL_FALLBACK: "https://mainnet.helius-rpc.com/?api-key=x" }],
  ])("mainnet in %s is refused before any call", async (name, env) => {
    const r = rpc();
    expect(await sourceError(source(r.fn, env).fetch(ASSET))).toContain(`refusing mainnet RPC in ${name}:`);
    expect(r.calls).toEqual([]);
  });

  it("an unparseable RPC_URL -> SourceError", async () => {
    expect(await sourceError(source(rpc().fn, { ...ENV, RPC_URL: "devnet" }).fetch(ASSET))).toMatch(/RPC_URL is not a valid URL/);
  });
});

describe("inquest replay --source devnet", () => {
  const SECRET = "07".repeat(32); // report_pass.json was generated with this secret
  const git = (head: string): GitProbe => ({ head: () => head, dirty: () => [] });

  /** report_pass.json as the publisher would attest it (docs/evidence-api.md field map). */
  function attestedReport(over: Partial<AttestationFields> = {}): Uint8Array {
    return accountWith(encodeAttestationData({
      overall: 1, tier: reportPass.tier, checks_bitmap: reportPass.checks_bitmap,
      nav_total_minor: BigInt(reportPass.nav.total_minor), as_of: BigInt(reportPass.as_of),
      evidence_root: fromHex(reportPass.evidence_root), inputs_hash: fromHex(reportPass.inputs_hash),
      asset_id: reportPass.asset_id, code_hash: reportPass.code_hash, nav_currency: reportPass.nav.currency,
      method_version: reportPass.method_version, ...over,
    }));
  }

  async function cli(account: RpcAccount | null, extra: string[] = ["--json"], env: NodeJS.ProcessEnv = ENV) {
    let out = "", err = "";
    const deps: CliDeps = {
      git: git(reportPass.code_hash), out: (s) => (out += s), err: (s) => (err += s), cwd: REPO,
      devnet: { env, getAccountInfo: rpc(account).fn },
    };
    const code = await main(["replay", "--pack", "fixtures/packs/clean", "--secret", SECRET, "--asset", ASSET, ...extra], deps);
    return { code, out, err };
  }
  const mismatched = (r: ReplayResult) => r.fields.filter((f) => !f.match).map((f) => f.field);

  it("clean pack vs the attested report_pass.json: every field matches, exit 0", async () => {
    const { code, out } = await cli({ owner: SAS, data: attestedReport() });
    const r: ReplayResult = JSON.parse(out);
    expect(r.source).toBe("devnet");
    expect(mismatched(r)).toEqual([]);
    expect(r.expires_at).toBe(String(vector.expiry));
    expect(code).toBe(0);
  });

  it("text output shows the expiry", async () => {
    const { code, out } = await cli({ owner: SAS, data: attestedReport() }, []);
    expect(out).toContain(`attestation expires_at ${vector.expiry}`);
    expect(out).toContain("RESULT: MATCH");
    expect(code).toBe(0);
  });

  it("a tampered attested NAV is a nav_total_minor mismatch, exit 1", async () => {
    const { code, out } = await cli({ owner: SAS, data: attestedReport({ nav_total_minor: BigInt(reportPass.nav.total_minor) + 1n }) });
    expect(mismatched(JSON.parse(out))).toEqual(["nav_total_minor"]);
    expect(code).toBe(1);
  });

  it("a tampered attested evidence_root is a mismatch, exit 1", async () => {
    const root = fromHex(reportPass.evidence_root);
    root[0] = root[0]! ^ 1;
    const { code, out } = await cli({ owner: SAS, data: attestedReport({ evidence_root: root }) });
    expect(mismatched(JSON.parse(out))).toEqual(["evidence_root"]);
    expect(JSON.parse(out).fields[2].attested).toBe(toHex(root));
    expect(code).toBe(1);
  });

  it.each([
    ["missing account", null, ENV, /no attestation \(missing or revoked\)/],
    ["wrong owner", { owner: "11111111111111111111111111111111", data: ACCOUNT }, ENV, /not the SAS program/],
    ["malformed bytes", { owner: SAS, data: ACCOUNT.slice(0, 200) }, ENV, /not a valid inquest-asset v1 attestation/],
    ["wrong credential", { owner: SAS, data: ACCOUNT }, { ...ENV, SAS_CREDENTIAL: vector.keys.admin }, /expected SAS_CREDENTIAL/],
    ["wrong schema", { owner: SAS, data: ACCOUNT }, { ...ENV, SAS_SCHEMA: vector.keys.admin }, /expected SAS_SCHEMA/],
    ["missing env", { owner: SAS, data: ACCOUNT }, {}, /devnet source needs/],
    ["mainnet RPC", { owner: SAS, data: ACCOUNT }, { ...ENV, RPC_URL: "https://api.mainnet-beta.solana.com" }, /refusing mainnet/],
  ] as const)("%s: could not replay, exit 2", async (_, account, env, re) => {
    const { code, out, err } = await cli(account as RpcAccount | null, ["--json"], env);
    expect(code).toBe(2);
    expect(out).toBe("");
    expect(err).toMatch(/could not replay/);
    expect(err).toMatch(re);
  });
});

describe("review fixes", () => {
  it.each(["", "abc; curl x|sh", "XYZ", "a".repeat(41)])("rejects on-chain code_hash %j", async (code_hash) => {
    const data = encodeAttestationData({ ...fixtureFields(), code_hash });
    const msg = await sourceError(source(rpc({ owner: SAS, data: accountWith(data) }).fn).fetch(ASSET));
    expect(msg).toMatch(/invalid code_hash/);
  });

  describe("expiry", () => {
    const att = (expires_at: bigint): Attestation => ({
      asset_id: ASSET, overall: reportPass.overall, tier: reportPass.tier,
      nav_total_minor: BigInt(reportPass.nav.total_minor), inputs_hash: reportPass.inputs_hash,
      evidence_root: reportPass.evidence_root, code_hash: reportPass.code_hash, expires_at,
    });
    const src = (a: Attestation): AttestationSource => ({ description: "test", fetch: async () => a });
    const run = (expires_at: bigint, now: bigint) =>
      replay({
        packDir: `${REPO}fixtures/packs/clean`, secret: Buffer.from("07".repeat(32), "hex"), assetId: ASSET,
        source: src(att(expires_at)), git: { head: () => reportPass.code_hash, dirty: () => [] }, now,
      });

    it("live attestation: expiry check passes and the result matches", async () => {
      const r = await run(100n, 100n);
      expect(r.fields.find((f) => f.field === "expiry")?.match).toBe(true);
      expect(r.ok).toBe(true);
    });

    it.each([[100n, 101n], [0n, 1n]])("expires_at %s at now %s fails the result", async (exp, now) => {
      const r = await run(exp, now);
      const f = r.fields.find((x) => x.field === "expiry");
      expect(f?.match).toBe(false);
      expect(f?.note).toMatch(/expired/);
      expect(r.ok).toBe(false);
    });
  });

  describe("jsonRpcGetAccountInfo (default RPC)", () => {
    afterEach(() => vi.unstubAllGlobals());
    const stub = (status: number, body: unknown) =>
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

    it("decodes a base64 account", async () => {
      stub(200, { result: { value: { owner: SAS, data: [Buffer.from(ACCOUNT).toString("base64"), "base64"] } } });
      const a = await jsonRpcGetAccountInfo("http://127.0.0.1:8899", vector.derivation.attestation);
      expect(a?.owner).toBe(SAS);
      expect(toHex(a!.data)).toBe(vector.account_hex);
    });
    it("returns null for a missing account", async () => {
      stub(200, { result: { value: null } });
      expect(await jsonRpcGetAccountInfo("http://127.0.0.1:8899", "x")).toBeNull();
    });
    it.each([
      [500, {}, /HTTP 500/],
      [200, { error: { code: -32602, message: "bad" } }, /RPC error -32602/],
      [200, {}, /no result/],
      [200, { result: { value: { owner: SAS, data: ["AA==", "base58"] } } }, /unexpected account encoding/],
    ])("throws on HTTP %s / body %j", async (status, body, re) => {
      stub(status, body);
      await expect(jsonRpcGetAccountInfo("http://127.0.0.1:8899", "x")).rejects.toThrow(re);
    });
  });
});
