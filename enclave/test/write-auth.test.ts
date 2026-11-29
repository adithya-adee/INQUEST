// Optional API key on POST /packs and POST /packs/{id}/run (public hosts such as Render).
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SealedPackStore,
  apiKeyOk,
  createEnclaveService,
  createIdentity,
  isPackWrite,
  writeAuthFromEnv,
  type EnclaveService,
} from "../src/index.js";
import { CODE_HASH, memoryQe, mockDstack } from "./helpers.js";

const FIX = new URL("../../fixtures/packs/clean/", import.meta.url);
const KEY = "k".repeat(24); // test value

function form(): FormData {
  const text = readFileSync(new URL("manifest.json", FIX), "utf8");
  const manifest = JSON.parse(text) as { files: { name: string }[] };
  const f = new FormData();
  f.append("manifest", text);
  for (const m of manifest.files) f.append("files", new Blob([readFileSync(new URL(m.name, FIX))]), m.name);
  return f;
}

async function start(requireApiKeyForWrites: boolean) {
  const id = await createIdentity(mockDstack().client, CODE_HASH, { qe: memoryQe });
  const dir = mkdtempSync(join(tmpdir(), "inquest-wauth-"));
  const app = await createEnclaveService({
    attestation: id.attestation,
    publish: async (pack_id) => ({ pack_id, action: "error", signatures: [], error: "unused" }),
    packs: { backend: new SealedPackStore(dir, randomBytes(32)), apiKey: KEY, requireApiKeyForWrites },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  return { app, dir, base: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}` };
}

describe("ENCLAVE_WRITE_REQUIRES_API_KEY on", () => {
  let s: { app: EnclaveService; dir: string; base: string };
  beforeAll(async () => {
    s = await start(true);
  });
  afterAll(async () => {
    await s.app.close();
    rmSync(s.dir, { recursive: true, force: true });
  });

  it("refuses POST /packs without a key, or with a wrong one (401)", async () => {
    for (const headers of [{}, { "x-api-key": "w".repeat(24) }]) {
      const r = await fetch(`${s.base}/packs`, { method: "POST", body: form(), headers });
      expect(r.status).toBe(401);
      expect(await r.json()).toEqual({ error: "unauthorized", message: "missing or invalid API key" });
    }
  });

  it("accepts POST /packs and /run with x-api-key or a Bearer key", async () => {
    const up = await fetch(`${s.base}/packs`, { method: "POST", body: form(), headers: { "x-api-key": KEY } });
    expect(up.status).toBe(201);
    const { pack_id } = (await up.json()) as { pack_id: string };
    expect((await fetch(`${s.base}/packs/${pack_id}/run`, { method: "POST" })).status).toBe(401);
    const run = await fetch(`${s.base}/packs/${pack_id}/run`, { method: "POST", headers: { authorization: `Bearer ${KEY}` } });
    expect(run.status).toBe(200);
    expect(((await run.json()) as { overall: string }).overall).toBe("PASS");
  });

  it("leaves /health and /attestation public", async () => {
    expect((await fetch(`${s.base}/health`)).status).toBe(200);
    expect((await fetch(`${s.base}/attestation`)).status).toBe(200);
  });
});

describe("ENCLAVE_WRITE_REQUIRES_API_KEY off (default)", () => {
  it("POST /packs needs no key, as in the evidence API", async () => {
    const s = await start(false);
    try {
      expect((await fetch(`${s.base}/packs`, { method: "POST", body: form() })).status).toBe(201);
    } finally {
      await s.app.close();
      rmSync(s.dir, { recursive: true, force: true });
    }
  });
});

describe("helpers", () => {
  it("isPackWrite: non-GET under /packs only", () => {
    expect(isPackWrite({ method: "POST", url: "/packs" })).toBe(true);
    expect(isPackWrite({ method: "POST", url: "/packs/pk_1/run?x=1" })).toBe(true);
    expect(isPackWrite({ method: "GET", url: "/packs/pk_1/report" })).toBe(false);
    expect(isPackWrite({ method: "POST", url: "/publish" })).toBe(false);
    expect(isPackWrite({ method: "POST", url: "/packsx" })).toBe(false);
  });

  it("apiKeyOk: x-api-key or Bearer, exact match only", () => {
    expect(apiKeyOk({ headers: { "x-api-key": KEY } }, KEY)).toBe(true);
    expect(apiKeyOk({ headers: { authorization: `Bearer ${KEY}` } }, KEY)).toBe(true);
    expect(apiKeyOk({ headers: {} }, KEY)).toBe(false);
    expect(apiKeyOk({ headers: { "x-api-key": `${KEY}x` } }, KEY)).toBe(false);
  });

  it("writeAuthFromEnv: 1/true on, unset/0/false off, junk refused", () => {
    expect(writeAuthFromEnv({ ENCLAVE_WRITE_REQUIRES_API_KEY: "1" })).toBe(true);
    expect(writeAuthFromEnv({ ENCLAVE_WRITE_REQUIRES_API_KEY: "true" })).toBe(true);
    expect(writeAuthFromEnv({})).toBe(false);
    expect(writeAuthFromEnv({ ENCLAVE_WRITE_REQUIRES_API_KEY: "0" })).toBe(false);
    expect(() => writeAuthFromEnv({ ENCLAVE_WRITE_REQUIRES_API_KEY: "yes" })).toThrow(/must be 1 or 0/);
  });
});
