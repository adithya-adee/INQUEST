// Enclave service: evidence-API-compatible routes over sealed storage, plus
// /health, /attestation and /publish (from the enclave's own report).
// Mirrors evidence-api/test/api.test.ts for the shared routes.
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { address } from "@solana/kit";
import { SAS_PROGRAM_ID } from "@inquest/publisher";
import { hex, recordSalt, verifyProof, type Report } from "@inquest/core";
import { loadPackDir, runPipeline } from "@inquest/evidence-api";
import {
  SealedPackStore,
  createEnclaveService,
  createIdentity,
  makePublisher,
  storedReports,
  type EnclaveIdentity,
  type EnclaveService,
} from "../src/index.js";
import { CODE_HASH, RecordingChain, memoryQe, mockDstack } from "./helpers.js";

const FIX = new URL("../../fixtures/packs/", import.meta.url);
const KEY = "test-api-key";
const TOKEN = "test-publish-token-0123456789";
const MAX = 64 * 1024;
const CREDENTIAL = address("6kpNtAqjtZCsUR9Y9CfEpbmrVc2zJfvWuBQkjoyRrA5z");
const SCHEMA = address("BnFhqY6ouGTRQx7fqBXd7pRPqPWwhUAzBJxZXZuTB5Ca");

let id: EnclaveIdentity;
let app: EnclaveService;
let base: string;
let dataDir: string;
let store: SealedPackStore;
const chain = new RecordingChain();

beforeAll(async () => {
  id = await createIdentity(mockDstack().client, CODE_HASH, { qe: memoryQe });
  dataDir = mkdtempSync(join(tmpdir(), "inquest-svc-"));
  store = new SealedPackStore(dataDir, randomBytes(32));
  app = await createEnclaveService({
    attestation: id.attestation,
    publishToken: TOKEN,
    publish: makePublisher({ signer: id.signer, credential: CREDENTIAL, schema: SCHEMA, fetchReport: storedReports(store), chain }),
    packs: { backend: store, apiKey: KEY, maxFileBytes: MAX },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

interface UploadOpts {
  manifest?: unknown;
  skip?: string[];
  extra?: Record<string, Uint8Array>;
}
async function upload(variant: string, o: UploadOpts = {}) {
  const dir = new URL(`${variant}/`, FIX);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as { files: { name: string }[] };
  const form = new FormData();
  const m = o.manifest === undefined ? manifest : o.manifest;
  if (m !== null) form.append("manifest", typeof m === "string" ? m : JSON.stringify(m));
  for (const f of manifest.files) {
    if (o.skip?.includes(f.name)) continue;
    form.append("files", new Blob([readFileSync(new URL(f.name, dir))]), f.name);
  }
  for (const [name, bytes] of Object.entries(o.extra ?? {})) form.append("files", new Blob([bytes as Uint8Array<ArrayBuffer>]), name);
  return fetch(`${base}/packs`, { method: "POST", body: form });
}
const run = (pid: string) => fetch(`${base}/packs/${pid}/run`, { method: "POST" });
const get = (path: string, key: string | null = KEY) => fetch(`${base}${path}`, { headers: key === null ? {} : { "x-api-key": key } });
const publish = (pid: string, token = TOKEN) =>
  fetch(`${base}/publish`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ pack_id: pid }) });

async function uploadAndRun(variant: string) {
  const up = await upload(variant);
  expect(up.status).toBe(201);
  const { pack_id, pack_secret } = (await up.json()) as { pack_id: string; pack_secret: string };
  const r = await run(pack_id);
  expect(r.status).toBe(200);
  const raw = await r.text();
  return { pack_id, pack_secret, raw, report: JSON.parse(raw) as Report };
}

describe("enclave routes", () => {
  it("GET /health is a superset of the evidence API's and the enclave's", async () => {
    const r = await fetch(`${base}/health`);
    expect(await r.json()).toEqual({ ok: true, status: "ok", code_hash: CODE_HASH });
  });

  it("GET /attestation is still served", async () => {
    expect(((await (await fetch(`${base}/attestation`)).json()) as { pubkey: string }).pubkey).toBe(id.signer.address);
  });
});

describe("evidence routes over sealed storage", () => {
  let clean: Awaited<ReturnType<typeof uploadAndRun>>;
  beforeAll(async () => {
    clean = await uploadAndRun("clean");
  });

  it("upload returns pack_id and a 32-byte pack_secret; run gives PASS with the enclave's code_hash", () => {
    expect(clean.pack_id).toMatch(/^pk_[0-9a-f]{32}$/);
    expect(clean.pack_secret).toMatch(/^[0-9a-f]{64}$/);
    expect(clean.report).toMatchObject({ overall: "PASS", pack_id: clean.pack_id, code_hash: CODE_HASH, checks_bitmap: 127 });
  });

  it("matches an offline replay from the documents + returned secret", async () => {
    const offline = runPipeline(await loadPackDir(fileURLToPath(new URL("clean/", FIX))), {
      packId: clean.pack_id,
      packSecret: Buffer.from(clean.pack_secret, "hex"),
      codeHash: CODE_HASH,
    });
    expect(JSON.stringify(offline.report)).toBe(clean.raw);
  });

  it("/run is idempotent (byte-identical)", async () => {
    expect(await (await run(clean.pack_id)).text()).toBe(clean.raw);
  });

  it("/report returns exactly what run returned", async () => {
    const r = await get(`/packs/${clean.pack_id}/report`);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe(clean.raw);
  });

  it.each(["C:C02", "F:title.pdf", "N:units"])("/proof for %s verifies against the evidence root", async (rid) => {
    const r = await get(`/packs/${clean.pack_id}/proof/${encodeURIComponent(rid)}`);
    expect(r.status).toBe(200);
    const p = (await r.json()) as Parameters<typeof verifyProof>[0] & { salt: string };
    expect(p.salt).toBe(hex(recordSalt(Buffer.from(clean.pack_secret, "hex"), rid)));
    expect(verifyProof(p, clean.report.evidence_root)).toBe(true);
  });

  it("nothing on disk is plaintext (HTTP path)", () => {
    const needles = ["%PDF", "title.pdf", clean.pack_secret, clean.report.evidence_root, "INQ-IN-2026-0001"];
    for (const e of readdirSync(dataDir, { recursive: true }) as string[]) {
      const p = join(dataDir, e);
      if (!statSync(p).isFile()) continue;
      const b = readFileSync(p);
      for (const n of needles) expect(b.includes(Buffer.from(n)), `${n} in ${e}`).toBe(false);
      expect(b.includes(Buffer.from(clean.pack_secret, "hex"))).toBe(false);
    }
  });
});

describe("evidence route errors (as in evidence-api)", () => {
  const unknown = `pk_${"0".repeat(32)}`;

  it.each([
    ["invalid JSON manifest", { manifest: "{not json" }],
    ["missing manifest", { manifest: null }],
    ["a file not in the manifest", { extra: { "extra.pdf": new Uint8Array([1, 2, 3]) } }],
  ])("422 for %s", async (_n, o) => {
    const r = await upload("clean", o);
    expect(r.status).toBe(422);
    expect(((await r.json()) as { error: string }).error).toBe("invalid_manifest");
  });

  it("413 for a file over the size limit", async () => {
    const r = await upload("clean", { extra: { "big.pdf": new Uint8Array(MAX + 1) } });
    expect(r.status).toBe(413);
    expect(((await r.json()) as { error: string }).error).toBe("payload_too_large");
  });

  it("415 for a non-multipart upload", async () => {
    const r = await fetch(`${base}/packs`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(415);
  });

  it.each([
    ["run unknown pack", () => run(unknown)],
    ["report unknown pack", () => get(`/packs/${unknown}/report`)],
    ["proof unknown pack", () => get(`/packs/${unknown}/proof/C%3AC01`)],
    ["malformed pack id", () => run("not-a-pack")],
  ])("404: %s", async (_n, call) => {
    expect((await call()).status).toBe(404);
  });

  it("409 for report/proof before run", async () => {
    const pid = ((await (await upload("clean")).json()) as { pack_id: string }).pack_id;
    expect((await get(`/packs/${pid}/report`)).status).toBe(409);
    expect((await get(`/packs/${pid}/proof/C%3AC01`)).status).toBe(409);
  });

  it.each(["report", "proof/C%3AC01"])("401 on /%s without or with a wrong API key, and for unknown packs", async (path) => {
    const pid = (await uploadAndRun("clean")).pack_id;
    const missing = await get(`/packs/${pid}/${path}`, null);
    expect(missing.status).toBe(401);
    expect(await missing.text()).not.toContain("evidence_root");
    expect((await get(`/packs/${pid}/${path}`, "wrong")).status).toBe(401);
    expect((await get(`/packs/${unknown}/${path}`, null)).status).toBe(401);
  });
});

describe("POST /publish uses the enclave's own report", () => {
  it("publishes from sealed storage with no outbound fetch", async () => {
    const { pack_id, report } = await uploadAndRun("clean");
    const spy = vi.spyOn(globalThis, "fetch");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const before = chain.sent.length;
      const r = await publish(pack_id);
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ pack_id, asset_id: report.asset_id, action: "create" });
      // the only fetch is this test's own call to /publish: the enclave fetched nothing
      expect(spy.mock.calls.map(([u]) => String(u))).toEqual([`${base}/publish`]);
      const [ix] = chain.sent[before]!;
      expect(ix!.programAddress).toBe(SAS_PROGRAM_ID);
      expect(ix!.accounts![1]!.address).toBe(id.signer.address);
    } finally {
      spy.mockRestore();
      log.mockRestore();
    }
  });

  it("refuses a pack that has not been run, and an unknown pack", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const pid = ((await (await upload("clean")).json()) as { pack_id: string }).pack_id;
      const notRun = await publish(pid);
      expect(notRun.status).toBe(502);
      expect(((await notRun.json()) as { error: string }).error).toMatch(/has not been run/);
      const unknown = await publish(`pk_${"1".repeat(32)}`);
      expect(((await unknown.json()) as { error: string }).error).toMatch(/unknown pack/);
      const bad = await publish("pk_fixture");
      expect(((await bad.json()) as { error: string }).error).toMatch(/unknown pack/);
    } finally {
      log.mockRestore();
    }
  });

  it("keeps bearer auth on /publish (and API key auth does not unlock it)", async () => {
    expect((await publish(`pk_${"1".repeat(32)}`, "wrong-token-0123456789")).status).toBe(401);
    expect((await publish(`pk_${"1".repeat(32)}`, KEY)).status).toBe(401);
  });
});
