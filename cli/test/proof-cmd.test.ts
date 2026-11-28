import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAddressDecoder, getAddressEncoder, type Address } from "@solana/kit";
import { SAS_PROGRAM_ID, concatBytes, deriveWith, encodeAttestationData, fromHex, i64, u8, vec } from "@inquest/publisher";
import { EXIT_MATCH, EXIT_MISMATCH, EXIT_UNVERIFIED, proofUrl, rpcGetAccount, runProofCommand, type ProofCmdDeps, type RawAccount } from "../src/proof-cmd.js";
import { REPO, realProof } from "./helpers.js";

const REPORT = JSON.parse(readFileSync(`${REPO}fixtures/report_pass.json`, "utf8")) as { evidence_root: string; inputs_hash: string; asset_id: string };
const ROOT = REPORT.evidence_root;
const PACK = "pk_5b8655b9198690bc640c123bd8d66f40";
const ASSET = REPORT.asset_id;
const addrOf = (fill: number): Address => getAddressDecoder().decode(new Uint8Array(32).fill(fill));
const CRED = addrOf(11);
const SCHEMA = addrOf(12);
const ENV = { EVIDENCE_API_URL: "http://localhost:8000/", API_KEY: "test-key", SAS_CREDENTIAL: CRED, SAS_SCHEMA: SCHEMA, RPC_URL: "https://api.devnet.solana.com" };

async function apiBody(over: Record<string, unknown> = {}) {
  const { proof } = await realProof("C:C02");
  return { pack_id: PACK, record_id: "C:C02", ...proof, ...over };
}

const jsonResponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A SAS Attestation account (contract §5) carrying `root` as evidence_root. */
async function attestationAccount(opts: { root?: string; assetId?: string; credential?: Address; nonce?: Address } = {}): Promise<Uint8Array> {
  const d = await deriveWith(ASSET, CRED, SCHEMA);
  const enc = getAddressEncoder();
  const data = encodeAttestationData({
    overall: 1,
    tier: 3,
    checks_bitmap: 127,
    nav_total_minor: 1250000000n,
    as_of: 1795824000n,
    evidence_root: fromHex(opts.root ?? ROOT),
    inputs_hash: fromHex(REPORT.inputs_hash),
    asset_id: opts.assetId ?? ASSET,
    code_hash: "0".repeat(40),
    nav_currency: "INR",
    method_version: "nav-v0.1",
  });
  return concatBytes([
    u8(2),
    new Uint8Array(enc.encode(opts.nonce ?? d.asset_pda)),
    new Uint8Array(enc.encode(opts.credential ?? CRED)),
    new Uint8Array(enc.encode(SCHEMA)),
    vec(data),
    new Uint8Array(enc.encode(addrOf(13))),
    i64(1803600000n),
    new Uint8Array(enc.encode(addrOf(14))),
  ]);
}

interface Harness {
  deps: ProofCmdDeps;
  lines: string[];
  fetch: ReturnType<typeof vi.fn>;
  getAccount: ReturnType<typeof vi.fn>;
}

function harness(opts: { body?: unknown; status?: number; account?: RawAccount | null; env?: Record<string, string | undefined>; fetchError?: Error } = {}): Harness {
  const lines: string[] = [];
  const fetch = vi.fn(async () => {
    if (opts.fetchError) throw opts.fetchError;
    return jsonResponse(opts.status ?? 200, opts.body);
  });
  const getAccount = vi.fn(async () => (opts.account === undefined ? null : opts.account));
  return {
    lines,
    fetch,
    getAccount,
    deps: { env: { ...ENV, ...opts.env }, fetch: fetch as unknown as typeof globalThis.fetch, getAccount, print: (l) => lines.push(l) },
  };
}

async function run(args: string[], h: Harness) {
  const code = await runProofCommand(args, h.deps);
  expect(h.lines).toHaveLength(1);
  expect(h.lines[0]).not.toContain("\n");
  return { code, out: JSON.parse(h.lines[0]!) as Record<string, unknown> };
}

const BASE = ["--pack", PACK, "--record", "C:C02"];

describe("inquest-cli proof --root", () => {
  it("exit 0 when the recomputed root matches; fetches the proof with the API key", async () => {
    const h = harness({ body: await apiBody() });
    const { code, out } = await run([...BASE, "--root", ROOT.toUpperCase()], h);
    expect(code).toBe(EXIT_MATCH);
    expect(out).toMatchObject({ command: "proof", verified: true, leaf_ok: true, pack_id: PACK, record_id: "C:C02", expected_root: ROOT, computed_root: ROOT, root_source: "argument" });
    expect(h.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = h.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`http://localhost:8000/packs/${PACK}/proof/C%3AC02`);
    expect(init).toMatchObject({ method: "GET", redirect: "error", headers: { "x-api-key": "test-key" } });
    expect(h.getAccount).not.toHaveBeenCalled();
  });

  it("exit 1 when the root differs", async () => {
    const h = harness({ body: await apiBody() });
    const { code, out } = await run([...BASE, "--root", "ab".repeat(32)], h);
    expect(code).toBe(EXIT_MISMATCH);
    expect(out).toMatchObject({ verified: false, computed_root: ROOT, expected_root: "ab".repeat(32) });
  });

  it("exit 1 when the server returns a tampered record (and its own root is ignored)", async () => {
    const body = await apiBody();
    const h = harness({ body: { ...body, record: { ...body.record, status: "failed" } } });
    const { code, out } = await run([...BASE, "--root", ROOT], h);
    expect(code).toBe(EXIT_MISMATCH);
    expect(out.leaf_ok).toBe(false);
  });

  it("exit 1 when the server's proof is consistent with a different root", async () => {
    const h = harness({ body: await apiBody({ root: "cd".repeat(32) }) });
    const { code } = await run([...BASE, "--root", "cd".repeat(32)], h);
    expect(code).toBe(EXIT_MISMATCH);
  });

  it.each([
    ["HTTP 401", { status: 401, body: { error: "unauthorized" } }, /401/],
    ["HTTP 404", { status: 404, body: { error: "not_found" } }, /404/],
    ["network error", { fetchError: new Error("ECONNREFUSED") }, /ECONNREFUSED/],
    ["malformed proof (short sibling)", { body: { pack_id: PACK, record_id: "C:C02", record: { record_id: "C:C02" }, salt: "00".repeat(32), leaf: "00".repeat(32), path: [{ sibling: "00", side: "left" }] } }, /sibling/],
    ["response for another pack", { body: { pack_id: "pk_other" } }, /pack_id/],
    ["response for another record", { body: { pack_id: PACK, record_id: "C:C03" } }, /record_id/],
    ["non-object body", { body: [1] }, /JSON object/],
    ["missing API_KEY", { env: { API_KEY: undefined } }, /API_KEY/],
    ["missing EVIDENCE_API_URL", { env: { EVIDENCE_API_URL: undefined } }, /EVIDENCE_API_URL/],
    ["non-http API URL", { env: { EVIDENCE_API_URL: "file:///etc/" } }, /unsupported API URL/],
  ] as const)("exit 2 on %s", async (_n, opts, msg) => {
    const h = harness({ body: await apiBody(), ...(opts as Parameters<typeof harness>[0]) });
    const { code, out } = await run([...BASE, "--root", ROOT], h);
    expect(code).toBe(EXIT_UNVERIFIED);
    expect(out.verified).toBe(false);
    expect(String(out.error)).toMatch(msg);
  });
});

describe("inquest-cli proof argument parsing", () => {
  it.each([
    ["no arguments", []],
    ["missing --record", ["--pack", PACK, "--root", ROOT]],
    ["missing --pack", ["--record", "C:C02", "--root", ROOT]],
    ["neither --root nor --asset", BASE],
    ["both --root and --asset", [...BASE, "--root", ROOT, "--asset", ASSET]],
    ["--rpc without --asset", [...BASE, "--root", ROOT, "--rpc", "http://127.0.0.1:8899"]],
    ["short --root", [...BASE, "--root", "ab"]],
    ["non-hex --root", [...BASE, "--root", "zz".repeat(32)]],
    ["unknown flag", [...BASE, "--root", ROOT, "--bogus"]],
    ["positional argument", [...BASE, "--root", ROOT, "extra"]],
    ["invalid pack id", ["--pack", "pk/../x", "--record", "C:C02", "--root", ROOT]],
    ["invalid record id", ["--pack", PACK, "--record", "X:1", "--root", ROOT]],
    ["invalid asset id", [...BASE, "--asset", "lower-case"]],
  ])("exit 2 on %s, with no network call", async (_n, args) => {
    const h = harness({ body: await apiBody() });
    const { code } = await run(args, h);
    expect(code).toBe(EXIT_UNVERIFIED);
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.getAccount).not.toHaveBeenCalled();
  });

  it("proofUrl encodes the pack and record ids", () => {
    expect(proofUrl("https://api.example/v1/", "pk_a", "F:title deed.pdf")).toBe("https://api.example/v1/packs/pk_a/proof/F%3Atitle%20deed.pdf");
  });
});

describe("inquest-cli proof --asset (root from the SAS attestation)", () => {
  const sas = async (o: Parameters<typeof attestationAccount>[0] = {}): Promise<RawAccount> => ({ owner: SAS_PROGRAM_ID, data: await attestationAccount(o) });

  it("exit 0 when the attested evidence_root matches; reads the derived attestation address", async () => {
    const h = harness({ body: await apiBody(), account: await sas() });
    const { code, out } = await run([...BASE, "--asset", ASSET], h);
    expect(code).toBe(EXIT_MATCH);
    const d = await deriveWith(ASSET, CRED, SCHEMA);
    expect(h.getAccount).toHaveBeenCalledWith(ENV.RPC_URL, d.attestation);
    expect(out).toMatchObject({ verified: true, root_source: "attestation", asset_id: ASSET, attestation: d.attestation, attestation_expiry: "1803600000", expected_root: ROOT });
  });

  it("--rpc overrides RPC_URL", async () => {
    const h = harness({ body: await apiBody(), account: await sas(), env: { RPC_URL: undefined } });
    const { code } = await run([...BASE, "--asset", ASSET, "--rpc", "http://127.0.0.1:8899"], h);
    expect(code).toBe(EXIT_MATCH);
    expect(h.getAccount.mock.calls[0]![0]).toBe("http://127.0.0.1:8899");
  });

  it("exit 1 when the attested root differs from the proof", async () => {
    const h = harness({ body: await apiBody(), account: await sas({ root: "11".repeat(32) }) });
    const { code, out } = await run([...BASE, "--asset", ASSET], h);
    expect(code).toBe(EXIT_MISMATCH);
    expect(out).toMatchObject({ expected_root: "11".repeat(32), computed_root: ROOT });
  });

  it.each([
    ["missing attestation", async () => ({ account: null }), /not found/],
    ["owner is not SAS", async () => ({ account: { owner: addrOf(99), data: await attestationAccount() } }), /owner/],
    ["garbage account data", async () => ({ account: { owner: SAS_PROGRAM_ID, data: Uint8Array.of(2, 1, 2) } }), /malformed/],
    ["wrong credential", async () => ({ account: await sas({ credential: addrOf(50) }) }), /credential/],
    ["nonce is not the asset PDA", async () => ({ account: await sas({ nonce: addrOf(51) }) }), /nonce/],
    ["attested asset_id differs", async () => ({ account: await sas({ assetId: "INQ-OTHER-1" }) }), /asset_id/],
    ["missing SAS_SCHEMA", async () => ({ account: await sas(), env: { SAS_SCHEMA: undefined } }), /SAS_SCHEMA/],
    ["missing RPC_URL and --rpc", async () => ({ account: await sas(), env: { RPC_URL: undefined } }), /RPC_URL/],
    ["mainnet RPC_URL", async () => ({ account: await sas(), env: { RPC_URL: "https://api.mainnet-beta.solana.com" } }), /mainnet/],
  ] as const)("exit 2 on %s", async (_n, make, msg) => {
    const h = harness({ body: await apiBody(), ...(await make()) });
    const { code, out } = await run([...BASE, "--asset", ASSET], h);
    expect(code).toBe(EXIT_UNVERIFIED);
    expect(String(out.error)).toMatch(msg);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("refuses a mainnet --rpc before any call", async () => {
    const h = harness({ body: await apiBody(), account: await sas() });
    const { code } = await run([...BASE, "--asset", ASSET, "--rpc", "https://mainnet.helius-rpc.com"], h);
    expect(code).toBe(EXIT_UNVERIFIED);
    expect(h.getAccount).not.toHaveBeenCalled();
  });
});

describe("rpcGetAccount (default RPC reader, mocked JSON-RPC transport)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends getAccountInfo base64/confirmed and decodes the account", async () => {
    const data = await attestationAccount();
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const req = JSON.parse(String(init.body)) as { id: unknown; method: string; params: unknown[] };
      return jsonResponse(200, {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          context: { slot: 1 },
          value: { owner: SAS_PROGRAM_ID, data: [Buffer.from(data).toString("base64"), "base64"], executable: false, lamports: 1, rentEpoch: 0, space: data.length },
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const acc = await rpcGetAccount("http://127.0.0.1:8899", addrOf(5));
    expect(acc?.owner).toBe(SAS_PROGRAM_ID);
    expect(Buffer.from(acc!.data).equals(Buffer.from(data))).toBe(true);
    const req = JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body)) as { method: string; params: unknown[] };
    expect(req.method).toBe("getAccountInfo");
    expect(req.params).toEqual([addrOf(5), { encoding: "base64", commitment: "confirmed" }]);
  });

  it("returns null for a missing account", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: RequestInit) => jsonResponse(200, { jsonrpc: "2.0", id: (JSON.parse(String(init.body)) as { id: unknown }).id, result: { context: { slot: 1 }, value: null } })));
    expect(await rpcGetAccount("http://127.0.0.1:8899", addrOf(5))).toBeNull();
  });

  it("refuses mainnet without calling fetch", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    await expect(rpcGetAccount("https://api.mainnet-beta.solana.com", addrOf(5))).rejects.toThrow(/mainnet/);
    expect(f).not.toHaveBeenCalled();
  });
});
