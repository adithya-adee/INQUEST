// API tests (plan §6.1 "API"): happy path, 422, 413, 404, 401, idempotent /run.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { Report, hex, recordSalt, verifyProof } from "@inquest/core";
import { buildApp, type AppConfig } from "../src/app.js";
import { loadPackDir } from "../src/ingest.js";
import { runPipeline } from "../src/pipeline.js";

const fixture = (v: string) => fileURLToPath(new URL(`../../fixtures/packs/${v}/`, import.meta.url));
const KEY = "test-api-key";
let app: FastifyInstance;
let cfg: AppConfig;
let base: string;

// Real HTTP (listen + fetch) rather than app.inject: exercises actual multipart
// encoding, and avoids light-my-request's require() of an ESM-only dep on Node 20.
interface Res { statusCode: number; payload: string; json(): any }
async function call(method: string, url: string, init: { headers?: Record<string, string>; body?: BodyInit } = {}): Promise<Res> {
  const r = await fetch(base + url, { method, ...init });
  const payload = await r.text();
  return { statusCode: r.status, payload, json: () => JSON.parse(payload) };
}

beforeAll(async () => {
  cfg = { apiKey: KEY, packSecretKey: "test-pack-secret-key", codeHash: "abc1234", dataDir: await mkdtemp(join(tmpdir(), "inquest-api-")), maxFileBytes: 64 * 1024 };
  app = await buildApp(cfg);
  await app.listen({ host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await app.close();
  await rm(cfg.dataDir, { recursive: true, force: true });
});

interface UploadOpts {
  manifest?: unknown | string | null; // null = omit; string = sent raw
  skip?: string[];
  extra?: Record<string, Uint8Array>;
}
async function upload(variant: string, o: UploadOpts = {}) {
  const dir = fixture(variant);
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  const form = new FormData();
  const m = o.manifest === undefined ? manifest : o.manifest;
  if (m !== null) form.append("manifest", typeof m === "string" ? m : JSON.stringify(m));
  for (const f of manifest.files as { name: string }[]) {
    if (o.skip?.includes(f.name)) continue;
    form.append("files", new Blob([await readFile(join(dir, f.name))]), f.name);
  }
  for (const [name, bytes] of Object.entries(o.extra ?? {})) form.append("files", new Blob([bytes as Uint8Array<ArrayBuffer>]), name);
  return call("POST", "/packs", { body: form });
}
const run = (id: string) => call("POST", `/packs/${id}/run`);
const get = (url: string, key: string | null = KEY) =>
  call("GET", url, { headers: key === null ? {} : { "x-api-key": key } });

async function uploadAndRun(variant: string) {
  const up = await upload(variant);
  expect(up.statusCode).toBe(201);
  const { pack_id, pack_secret } = up.json();
  const r = await run(pack_id);
  expect(r.statusCode).toBe(200);
  return { pack_id, pack_secret: pack_secret as string, report: Report.parse(r.json()), raw: r.payload };
}

describe("GET /health", () => {
  it("is open and reports the code hash", async () => {
    const r = await call("GET", "/health");
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: "ok", code_hash: "abc1234" });
  });
});

describe("happy path: upload + run + report + proof", () => {
  let clean: Awaited<ReturnType<typeof uploadAndRun>>;
  beforeAll(async () => {
    clean = await uploadAndRun("clean");
  });

  it("upload returns a pack id and a 32-byte pack secret", () => {
    expect(clean.pack_id).toMatch(/^pk_[0-9a-f]{32}$/);
    expect(clean.pack_secret).toMatch(/^[0-9a-f]{64}$/);
  });

  it("run returns a valid PASS report bound to this pack and code", () => {
    expect(clean.report.overall).toBe("PASS");
    expect(clean.report.pack_id).toBe(clean.pack_id);
    expect(clean.report.code_hash).toBe("abc1234");
    expect(clean.report.checks_bitmap).toBe(127);
  });

  it("report endpoint returns exactly what run returned", async () => {
    const r = await get(`/packs/${clean.pack_id}/report`);
    expect(r.statusCode).toBe(200);
    expect(r.payload).toBe(clean.raw);
  });

  it("the sponsor can replay offline with the returned secret and get the same report", async () => {
    const offline = runPipeline(await loadPackDir(fixture("clean")), {
      packId: clean.pack_id, packSecret: Buffer.from(clean.pack_secret, "hex"), codeHash: "abc1234",
    });
    expect(JSON.stringify(offline.report)).toBe(clean.raw);
  });

  it.each(["C:C02", "F:title.pdf", "N:units"])("proof for %s verifies against the evidence root", async (rid) => {
    const r = await get(`/packs/${clean.pack_id}/proof/${encodeURIComponent(rid)}`);
    expect(r.statusCode).toBe(200);
    const p = r.json();
    expect(p.record.record_id).toBe(rid);
    expect(p.root).toBe(clean.report.evidence_root);
    expect(p.salt).toBe(hex(recordSalt(Buffer.from(clean.pack_secret, "hex"), rid)));
    expect(verifyProof(p, clean.report.evidence_root)).toBe(true);
  });

  it("pack_secret is shown once: never in later responses, never stored in clear", async () => {
    const later = [clean.raw, (await get(`/packs/${clean.pack_id}/report`)).payload,
      (await get(`/packs/${clean.pack_id}/proof/C%3AC01`)).payload];
    for (const body of later) expect(body).not.toContain(clean.pack_secret);
    const packDir = join(cfg.dataDir, "packs", clean.pack_id);
    for (const f of await readdir(packDir)) {
      if (f.endsWith(".json")) expect(await readFile(join(packDir, f), "utf8")).not.toContain(clean.pack_secret);
    }
  });
});

describe("POST /packs/:id/run is idempotent", () => {
  it("same pack twice gives byte-identical reports", async () => {
    const { pack_id, raw } = await uploadAndRun("clean");
    const again = await run(pack_id);
    expect(again.statusCode).toBe(200);
    expect(again.payload).toBe(raw);
  });

  it("two uploads of the same pack differ only in pack_id and evidence_root (fresh secret)", async () => {
    const a = (await uploadAndRun("clean")).report;
    const b = (await uploadAndRun("clean")).report;
    expect({ ...a, pack_id: "", evidence_root: "" }).toEqual({ ...b, pack_id: "", evidence_root: "" });
    expect(a.evidence_root).not.toBe(b.evidence_root);
  });
});

describe("failing packs through the API", () => {
  it("tampered owner -> FAIL on C02", async () => {
    const { report } = await uploadAndRun("tampered_owner");
    expect(report.overall).toBe("FAIL");
    expect(report.checks.find((c) => c.id === "C02")?.status).toBe("failed");
  });

  it("a listed file that was not uploaded fails C01", async () => {
    const up = await upload("clean", { skip: ["insurance.pdf"] });
    expect(up.statusCode).toBe(201);
    const report = (await run(up.json().pack_id)).json();
    expect(report.overall).toBe("FAIL");
    expect(report.checks[0]).toMatchObject({ id: "C01", status: "failed" });
    expect(report.checks[0].detail).toContain("insurance.pdf");
  });
});

describe("422 bad manifest", () => {
  const cases: [string, UploadOpts][] = [
    ["no manifest", { manifest: null }],
    ["manifest is not JSON", { manifest: "{not json" }],
    ["schema violation (asset_type)", { manifest: { asset_type: "car" } }],
    ["fx_rate_e8 not a positive integer", { manifest: { fx_rate_e8: 0 } }],
    ["file not listed in manifest", { extra: { "extra.pdf": new Uint8Array([1, 2, 3]) } }],
  ];
  it.each(cases)("%s", async (_, o) => {
    if (o.manifest && typeof o.manifest === "object") {
      const base = JSON.parse(await readFile(join(fixture("clean"), "manifest.json"), "utf8"));
      o = { ...o, manifest: { ...base, ...o.manifest } };
    }
    const r = await upload("clean", o);
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("invalid_manifest");
  });

  it("duplicate file names in manifest", async () => {
    const base = JSON.parse(await readFile(join(fixture("clean"), "manifest.json"), "utf8"));
    const r = await upload("clean", { manifest: { ...base, files: [...base.files, base.files[0]] } });
    expect(r.statusCode).toBe(422);
    expect(r.json().message).toContain("duplicate");
  });

  it("nothing is stored for a rejected upload", async () => {
    const before = await readdir(join(cfg.dataDir, "packs"));
    await upload("clean", { manifest: "{not json" });
    expect(await readdir(join(cfg.dataDir, "packs"))).toEqual(before);
  });
});

describe("413 oversize", () => {
  it("rejects a file over the size limit", async () => {
    const r = await upload("clean", { extra: { "big.pdf": new Uint8Array(cfg.maxFileBytes + 1) } });
    expect(r.statusCode).toBe(413);
    expect(r.json().error).toBe("payload_too_large");
  });
});

describe("415 not multipart", () => {
  it("rejects a JSON body on POST /packs", async () => {
    const r = await call("POST", "/packs", { headers: { "content-type": "application/json" }, body: JSON.stringify({ asset_id: "x" }) });
    expect(r.statusCode).toBe(415);
  });
});

describe("404 unknown pack or record", () => {
  const unknown = `pk_${"0".repeat(32)}`;
  it.each([
    ["run unknown pack", () => run(unknown)],
    ["report unknown pack", () => get(`/packs/${unknown}/report`)],
    ["proof unknown pack", () => get(`/packs/${unknown}/proof/C%3AC01`)],
    ["malformed pack id", () => run("..%2F..%2Fetc")],
    ["malformed pack id on report", () => get("/packs/not-a-pack/report")],
  ])("%s", async (_, call) => {
    expect((await call()).statusCode).toBe(404);
  });

  it("unknown record id", async () => {
    const { pack_id } = await uploadAndRun("clean");
    const r = await get(`/packs/${pack_id}/proof/C%3AC99`);
    expect(r.statusCode).toBe(404);
  });

  it("report before run is 409, not 404", async () => {
    const up = await upload("clean");
    const id = up.json().pack_id;
    expect((await get(`/packs/${id}/report`)).statusCode).toBe(409);
    expect((await get(`/packs/${id}/proof/C%3AC01`)).statusCode).toBe(409);
  });
});

describe("401 API key on /report and /proof", () => {
  let id: string;
  beforeAll(async () => {
    id = (await uploadAndRun("clean")).pack_id;
  });
  for (const path of ["report", "proof/C%3AC01"]) {
    it(`${path}: missing key`, async () => {
      const r = await get(`/packs/${id}/${path}`, null);
      expect(r.statusCode).toBe(401);
      expect(r.payload).not.toContain("evidence_root");
    });
    it(`${path}: wrong key`, async () => {
      expect((await get(`/packs/${id}/${path}`, "wrong")).statusCode).toBe(401);
    });
    it(`${path}: Bearer token accepted`, async () => {
      const r = await call("GET", `/packs/${id}/${path}`, { headers: { authorization: `Bearer ${KEY}` } });
      expect(r.statusCode).toBe(200);
    });
  }
  it("unknown pack without a key is 401, not 404 (no existence leak)", async () => {
    expect((await get(`/packs/pk_${"0".repeat(32)}/report`, null)).statusCode).toBe(401);
  });
  it("upload, run and health need no key", async () => {
    const up = await upload("clean");
    expect(up.statusCode).toBe(201);
    expect((await run(up.json().pack_id)).statusCode).toBe(200);
  });
});
