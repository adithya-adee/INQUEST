import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { address } from "@solana/kit";
import { SAS_PROGRAM_ID, parseReport, type PublisherReport } from "@inquest/publisher";
import {
  DEFAULT_PORT,
  createEnclaveServer,
  createIdentity,
  makePublisher,
  portFromEnv,
  type EnclaveIdentity,
} from "../src/index.js";
import { CODE_HASH, DEV_ROOTS, RecordingChain, memoryQe, mockDstack, repoJson } from "./helpers.js";

const PASS_JSON = repoJson("fixtures/report_pass.json");
const PASS = parseReport(PASS_JSON);
const FAIL = parseReport(repoJson("fixtures/report_fail_c02.json"));
const CREDENTIAL = address("6kpNtAqjtZCsUR9Y9CfEpbmrVc2zJfvWuBQkjoyRrA5z");
const SCHEMA = address("BnFhqY6ouGTRQx7fqBXd7pRPqPWwhUAzBJxZXZuTB5Ca");

let id: EnclaveIdentity;
let base: string;
let close: () => Promise<void>;
let chain: RecordingChain;
const reports = new Map<string, PublisherReport>();
const fetchReport = vi.fn(async (packId: string) => {
  const r = reports.get(packId);
  if (!r) throw new Error(`evidence API returned 404 for pack ${packId}`);
  return r;
});

beforeAll(async () => {
  id = await createIdentity(mockDstack().client, CODE_HASH, { qe: memoryQe });
  const server = createEnclaveServer({
    attestation: id.attestation,
    publish: (packId) =>
      makePublisher({ signer: id.signer, credential: CREDENTIAL, schema: SCHEMA, fetchReport, chain })(packId),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => new Promise((r) => server.close(() => r()));
});
afterAll(() => close());
beforeEach(() => {
  chain = new RecordingChain();
  fetchReport.mockClear();
  reports.clear();
  reports.set("pk_pass", PASS);
  reports.set("pk_fail", FAIL);
});

const post = (body: string) =>
  fetch(`${base}/publish`, { method: "POST", headers: { "content-type": "application/json" }, body });

describe("enclave HTTP API", () => {
  it("GET /health", async () => {
    const r = await fetch(`${base}/health`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
  });

  it("GET /attestation returns exactly the contract fields", async () => {
    const r = await fetch(`${base}/attestation`);
    expect(r.status).toBe(200);
    const a = (await r.json()) as Record<string, unknown>;
    expect(Object.keys(a).sort()).toEqual(
      [
        "code_hash",
        "doc_hash_hex",
        "event_log",
        "measurement_hex",
        "platform",
        "pubkey",
        "quote_hex",
        "report_data_hex",
        "trust_root_fingerprint",
      ].sort(),
    );
    expect(a).toEqual(id.attestation);
    expect(a.platform).toBe(5);
    expect(a.pubkey).toBe(id.signer.address);
    expect(a.trust_root_fingerprint).toBe(DEV_ROOTS[0]!.fingerprint);
  });

  it("POST /publish (PASS, no attestation) creates with the ENCLAVE key as signer and payer", async () => {
    const vlog = vi.spyOn(console, "log").mockImplementation(() => {});
    const r = await post(JSON.stringify({ pack_id: "pk_pass" }));
    vlog.mockRestore();
    expect(r.status).toBe(200);
    const line = (await r.json()) as Record<string, unknown>;
    expect(line).toMatchObject({ pack_id: "pk_pass", asset_id: PASS.asset_id, action: "create", signatures: ["sig1"] });
    expect(fetchReport).toHaveBeenCalledWith("pk_pass");
    const [ix] = chain.sent[0]!;
    expect(ix!.programAddress).toBe(SAS_PROGRAM_ID);
    expect(ix!.accounts![0]!.address).toBe(id.signer.address); // payer
    expect(ix!.accounts![1]!.address).toBe(id.signer.address); // attestation signer
  });

  it("POST /publish (FAIL, no attestation) is a no-op", async () => {
    vi.spyOn(console, "log").mockImplementationOnce(() => {});
    const r = await post(JSON.stringify({ pack_id: "pk_fail" }));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ action: "noop", signatures: [] });
    expect(chain.sent).toHaveLength(0);
  });

  it("POST /publish returns the publisher's error line as 502", async () => {
    vi.spyOn(console, "log").mockImplementationOnce(() => {});
    const r = await post(JSON.stringify({ pack_id: "pk_missing" }));
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ pack_id: "pk_missing", action: "error", signatures: [] });
  });

  it.each([
    ["a report in the body", JSON.stringify({ pack_id: "pk_pass", report: PASS_JSON })],
    ["a bare report", JSON.stringify(PASS_JSON)],
    ["extra fields", JSON.stringify({ pack_id: "pk_pass", overall: "PASS" })],
  ])("POST /publish refuses %s and never fetches or sends", async (_n, body) => {
    const r = await post(body);
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toMatch(/only accepts \{pack_id\}/);
    expect(fetchReport).not.toHaveBeenCalled();
    expect(chain.sent).toHaveLength(0);
  });

  it.each([
    ["not JSON", "pack_id=pk_pass", /JSON/],
    ["an array", "[]", /JSON \{pack_id\}/],
    ["a path-y pack id", JSON.stringify({ pack_id: "../etc" }), /invalid pack_id/],
    ["a numeric pack id", JSON.stringify({ pack_id: 1 }), /invalid pack_id/],
  ])("POST /publish rejects %s", async (_n, body, re) => {
    const r = await post(body);
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toMatch(re);
    expect(fetchReport).not.toHaveBeenCalled();
  });

  it("POST /publish rejects an oversized body", async () => {
    const r = await post(JSON.stringify({ pack_id: "x".repeat(5000) }));
    expect(r.status).toBe(413);
  });

  it("405 on wrong method, 404 on unknown path", async () => {
    expect((await fetch(`${base}/publish`)).status).toBe(405);
    expect((await fetch(`${base}/attestation`, { method: "POST" })).status).toBe(405);
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });
});

describe("ENCLAVE_PORT", () => {
  it("defaults to 8787", () => {
    expect(portFromEnv({})).toBe(DEFAULT_PORT);
    expect(DEFAULT_PORT).toBe(8787);
  });
  it("reads a valid port and rejects junk", () => {
    expect(portFromEnv({ ENCLAVE_PORT: "9000" })).toBe(9000);
    expect(() => portFromEnv({ ENCLAVE_PORT: "0" })).toThrow(/ENCLAVE_PORT/);
    expect(() => portFromEnv({ ENCLAVE_PORT: "80a" })).toThrow(/ENCLAVE_PORT/);
  });
});
