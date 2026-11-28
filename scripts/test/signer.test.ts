// Pluggable signer: publisher log parsing and the enclave service contract, with a mocked fetch.
import { describe, expect, it, vi } from "vitest";
import {
  EnclaveSigner,
  LocalPublisherSigner,
  enclaveHealthy,
  fetchEnclaveAttestation,
  parseEnclaveAttestation,
  parsePublishLog,
  platformCode,
  selectSigner,
} from "../local/signer.js";
import { assertLocalUrl } from "../local/runtime.js";
import { assertNotMainnet } from "@inquest/publisher";

const PACK = "pk_905b0b31f63c9e36893b5182ca92616a";
const LOG = {
  pack_id: PACK,
  asset_id: "INQ-IN-2026-0001",
  attestation: "3fdFLpwfz6BNR1YSxuVesJFxt8wMZkH2HqFoBqMbDu7T",
  action: "create",
  signatures: ["4bzf1k5Zfp1uqqkcN9rKXbLTYywMLjWaMQsKMAkxudz6aGE1vU9QdQUypNgP963uPL38bJjWxKQ52rJYf2QtKV31"],
};
// Shape of the enclave service (feat/enclave) GET /attestation: dstack TDX, platform 5.
const ATT = {
  pubkey: "3uo1GCPb2HByVuVaW6jmx6z4cc6woKNG8MeNm3SK9g7B",
  code_hash: "bd8e8f51fe1ec51689120973243395cb18ca53bf",
  report_data_hex: "12".repeat(64),
  quote_hex: "04000200",
  event_log: "[{\"imr\":3,\"event\":\"app-id\"}]",
  measurement_hex: "ab".repeat(48),
  doc_hash_hex: "cd".repeat(32),
  platform: 5,
};

const mockFetch = (status: number, body: unknown) =>
  vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );

describe("parsePublishLog", () => {
  it("accepts an object or the last JSON line of stdout", () => {
    expect(parsePublishLog(LOG)).toEqual(LOG);
    expect(parsePublishLog(`noise\n${JSON.stringify(LOG)}\n`)).toEqual(LOG);
  });
  it("surfaces publisher errors and rejects malformed logs", () => {
    expect(() => parsePublishLog({ pack_id: PACK, action: "error", signatures: [], error: "evidence API returned 409" })).toThrow(/409/);
    expect(() => parsePublishLog({ ...LOG, action: "attest" })).toThrow(/unknown action/);
    expect(() => parsePublishLog({ ...LOG, attestation: undefined })).toThrow(/attestation/);
    expect(() => parsePublishLog({ ...LOG, signatures: "x" })).toThrow(/signatures/);
    expect(() => parsePublishLog("not json")).toThrow(/not a JSON log line/);
    expect(() => parsePublishLog([LOG])).toThrow(/not a JSON object/);
  });
});

describe("EnclaveSigner", () => {
  it("sends Authorization: Bearer <ENCLAVE_PUBLISH_TOKEN> when a token is set, and none otherwise", async () => {
    const f = mockFetch(200, LOG);
    await new EnclaveSigner("http://127.0.0.1:7000", f as unknown as typeof fetch, "t0k3n-abcdefghijklmnop").publish(PACK);
    expect((f.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ authorization: "Bearer t0k3n-abcdefghijklmnop" });
    const g = mockFetch(200, LOG);
    await new EnclaveSigner("http://127.0.0.1:7000", g as unknown as typeof fetch).publish(PACK);
    expect(((g.mock.calls[0]![1] as RequestInit).headers as Record<string, string>).authorization).toBeUndefined();
  });

  it("POSTs {pack_id} to {ENCLAVE_URL}/publish and returns the log line", async () => {
    const f = mockFetch(200, LOG);
    const log = await new EnclaveSigner("http://127.0.0.1:7000/", f as unknown as typeof fetch).publish(PACK);
    expect(log).toEqual(LOG);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:7000/publish");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ pack_id: PACK });
    expect((init?.headers as Record<string, string>)["content-type"]).toBe("application/json");
  });
  it("surfaces the 502 error log line from the enclave", async () => {
    const f = mockFetch(502, { pack_id: PACK, action: "error", signatures: [], error: "evidence API returned 409 for pack x" });
    await expect(new EnclaveSigner("http://127.0.0.1:8787", f as unknown as typeof fetch).publish(PACK)).rejects.toThrow(/502: publisher error: evidence API returned 409/);
  });
  it("enclaveHealthy expects 200 {ok: true}", async () => {
    expect(await enclaveHealthy("http://e", mockFetch(200, { ok: true }) as unknown as typeof fetch)).toBe(true);
    expect(await enclaveHealthy("http://e", mockFetch(200, { ok: false }) as unknown as typeof fetch)).toBe(false);
    expect(await enclaveHealthy("http://e", mockFetch(500, {}) as unknown as typeof fetch)).toBe(false);
  });
  it("also accepts a text/plain log line body", async () => {
    const f = mockFetch(200, JSON.stringify(LOG) + "\n");
    expect((await new EnclaveSigner("http://127.0.0.1:7000", f as unknown as typeof fetch).publish(PACK)).action).toBe("create");
  });
  it("fails on HTTP errors, error logs and bad pack ids without calling out", async () => {
    await expect(new EnclaveSigner("http://e", mockFetch(500, "boom") as unknown as typeof fetch).publish(PACK)).rejects.toThrow(/500/);
    await expect(
      new EnclaveSigner("http://e", mockFetch(200, { pack_id: PACK, action: "error", signatures: [], error: "not authorized" }) as unknown as typeof fetch).publish(PACK),
    ).rejects.toThrow(/not authorized/);
    const f = mockFetch(200, LOG);
    await expect(new EnclaveSigner("http://e", f as unknown as typeof fetch).publish("../etc")).rejects.toThrow(/invalid pack id/);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("enclave attestation", () => {
  it("parses the enclave service shape (extra fields ignored)", () => {
    const a = parseEnclaveAttestation(ATT);
    expect(a.pubkey).toBe(ATT.pubkey);
    expect(a.platform).toBe(5);
    expect(a.measurement).toEqual(new Uint8Array(48).fill(0xab));
    expect(a.docHash).toEqual(new Uint8Array(32).fill(0xcd));
    expect(a.expiresAt).toBeUndefined();
    expect(parseEnclaveAttestation({ ...ATT, expires_at: 1_800_000_000 }).expiresAt).toBe(1_800_000_000n);
  });
  it("rejects wrong lengths, zero measurement, bad pubkey and unknown platforms", () => {
    expect(() => parseEnclaveAttestation({ ...ATT, measurement_hex: "ab".repeat(32) })).toThrow(/measurement_hex/);
    expect(() => parseEnclaveAttestation({ ...ATT, measurement_hex: "00".repeat(48) })).toThrow(/all zero/);
    expect(() => parseEnclaveAttestation({ ...ATT, doc_hash_hex: "zz" })).toThrow(/doc_hash_hex/);
    expect(() => parseEnclaveAttestation({ ...ATT, pubkey: "nope" })).toThrow();
    expect(() => parseEnclaveAttestation({ ...ATT, platform: "sgx" })).toThrow(/unsupported enclave platform/);
    expect(() => parseEnclaveAttestation({ ...ATT, expires_at: "soon" })).toThrow(/expires_at/);
  });
  it("platform codes follow contract §15 (1 SEV-SNP, 2 Nitro, 3 GCP, 5 TDX)", () => {
    expect([platformCode("sev_snp"), platformCode("AWS-Nitro"), platformCode("gcp"), platformCode("tdx"), platformCode(5), platformCode("2")]).toEqual([1, 2, 3, 5, 5, 2]);
    expect(() => platformCode(4)).toThrow();
    expect(() => platformCode(0)).toThrow();
  });
  it("GETs {ENCLAVE_URL}/attestation", async () => {
    const f = mockFetch(200, ATT);
    const a = await fetchEnclaveAttestation("http://127.0.0.1:7000", f as unknown as typeof fetch);
    expect(a.platform).toBe(5);
    expect(f.mock.calls[0]![0]).toBe("http://127.0.0.1:7000/attestation");
    await expect(fetchEnclaveAttestation("http://e", mockFetch(503, {}) as unknown as typeof fetch)).rejects.toThrow(/503/);
  });
});

describe("selectSigner / local-only URLs", () => {
  it("defaults to the local publisher key; ENCLAVE_URL switches to the enclave", () => {
    expect(selectSigner({}, {})).toBeInstanceOf(LocalPublisherSigner);
    expect(selectSigner({ ENCLAVE_URL: " " }, {})).toBeInstanceOf(LocalPublisherSigner);
    expect(selectSigner({ ENCLAVE_URL: "http://127.0.0.1:7000" }, {}).kind).toBe("enclave");
  });
  it("assertLocalUrl allows only this machine and never mainnet", () => {
    expect(() => assertLocalUrl("http://127.0.0.1:8899")).not.toThrow();
    expect(() => assertLocalUrl("http://localhost:8000")).not.toThrow();
    expect(() => assertLocalUrl("https://api.devnet.solana.com")).toThrow(/non-local/);
    expect(() => assertLocalUrl("https://api.mainnet-beta.solana.com")).toThrow(/mainnet/);
    // the shared publisher/cli/replay guard allows localnet explicitly
    expect(() => assertNotMainnet("http://127.0.0.1:8899")).not.toThrow();
    expect(() => assertNotMainnet("http://localhost:8899")).not.toThrow();
  });
});

describe("enclave unreachable", () => {
  it("names the enclave URL instead of a bare fetch failure", async () => {
    const f = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(new EnclaveSigner("http://127.0.0.1:8787", f as unknown as typeof fetch).publish(PACK)).rejects.toThrow(/unreachable at http:\/\/127.0.0.1:8787/);
    await expect(fetchEnclaveAttestation("http://127.0.0.1:8787", f as unknown as typeof fetch)).rejects.toThrow(/unreachable/);
  });
});
