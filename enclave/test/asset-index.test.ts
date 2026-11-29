// Asset index (latest pack + last publish per asset) and its routes: /assets/* and /packs/{id}/bundle.
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AssetIndex,
  SealedPackStore,
  SealedStoreError,
  createEnclaveService,
  createIdentity,
  isSourceLabel,
  memoryPersistence,
  recordingPublish,
  sealedPersistence,
  type EnclaveService,
  type PublishLine,
} from "../src/index.js";
import { CODE_HASH, memoryQe, mockDstack } from "./helpers.js";

const FIX = new URL("../../fixtures/packs/", import.meta.url);
const KEY = "test-api-key";
const ASSET = "INQ-IN-2026-0001";

describe("AssetIndex", () => {
  it("records the latest pack and the last publish per asset, sorted by asset_id", async () => {
    const idx = await AssetIndex.open(memoryPersistence());
    await idx.setLatest("INQ-IN-2026-0002", { pack_id: "pk_b", source: { kind: "sample", name: "b.zip" }, overall: "PASS" });
    await idx.setLatest(ASSET, { pack_id: "pk_a", source: { kind: "upload", name: "a.zip" }, overall: "FAIL" });
    await idx.recordPublish(ASSET, { pack_id: "pk_a", action: "revoke" });
    expect(idx.list().map((e) => e.asset_id)).toEqual([ASSET, "INQ-IN-2026-0002"]);
    expect(idx.get(ASSET)).toEqual({
      asset_id: ASSET,
      latest: { pack_id: "pk_a", source: { kind: "upload", name: "a.zip" }, overall: "FAIL" },
      published: { pack_id: "pk_a", action: "revoke" },
    });
    expect(idx.get("INQ-IN-2026-0009")).toBeNull();
  });

  it("refuses an invalid asset_id", async () => {
    const idx = await AssetIndex.open(memoryPersistence());
    await expect(idx.recordPublish("bad id!", { pack_id: "pk_a", action: "create" })).rejects.toThrow(/invalid asset_id/);
    expect(idx.list()).toEqual([]);
  });

  it("survives a restart through sealed persistence; nothing readable on disk", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inquest-idx-"));
    try {
      const root = randomBytes(32);
      const a = await AssetIndex.open(sealedPersistence(dir, root));
      await a.setLatest(ASSET, { pack_id: "pk_a", source: { kind: "sample", name: "secret-name.zip" }, overall: "PASS" });
      const b = await AssetIndex.open(sealedPersistence(dir, root));
      expect(b.get(ASSET)?.latest?.pack_id).toBe("pk_a");
      const raw = readFileSync(join(dir, "index", readdirSync(join(dir, "index"))[0]!));
      expect(raw.includes(Buffer.from(ASSET))).toBe(false);
      expect(raw.includes(Buffer.from("secret-name"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses to open the index under a different root key", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inquest-idx-"));
    try {
      const a = await AssetIndex.open(sealedPersistence(dir, randomBytes(32)));
      await a.setLatest(ASSET, { pack_id: "pk_a", source: { kind: "sample", name: "a.zip" }, overall: "PASS" });
      await expect(AssetIndex.open(sealedPersistence(dir, randomBytes(32)))).rejects.toThrow(SealedStoreError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("isSourceLabel accepts {kind, name} only", () => {
    expect(isSourceLabel({ kind: "sample", name: "property-clean.zip" })).toBe(true);
    expect(isSourceLabel({ kind: "upload", name: "My pack.zip" })).toBe(true);
    expect(isSourceLabel({ kind: "disk", name: "a.zip" })).toBe(false);
    expect(isSourceLabel({ kind: "sample", name: "../etc/passwd" })).toBe(false);
    expect(isSourceLabel({ kind: "sample", name: "a.zip", extra: 1 })).toBe(false);
    expect(isSourceLabel("a.zip")).toBe(false);
  });
});

describe("recordingPublish", () => {
  const line = (l: Partial<PublishLine>): PublishLine => ({ pack_id: "pk_a", action: "create", signatures: [], ...l });

  it("records a publish that reached the chain", async () => {
    const idx = await AssetIndex.open(memoryPersistence());
    const pub = recordingPublish(async () => line({ asset_id: ASSET, action: "revoke" }), idx);
    expect((await pub("pk_a")).action).toBe("revoke");
    expect(idx.get(ASSET)?.published).toEqual({ pack_id: "pk_a", action: "revoke" });
  });

  it("does not record an error line, and still returns the line if recording fails", async () => {
    const idx = await AssetIndex.open(memoryPersistence());
    await recordingPublish(async () => line({ asset_id: ASSET, action: "error", error: "boom" }), idx)("pk_a");
    expect(idx.get(ASSET)).toBeNull();
    const broken = await AssetIndex.open({ load: async () => null, save: async () => Promise.reject(new Error("disk full")) });
    const warnings: string[] = [];
    const r = await recordingPublish(async () => line({ asset_id: ASSET }), broken, (m) => warnings.push(m))("pk_a");
    expect(r.action).toBe("create");
    expect(warnings[0]).toMatch(/disk full/);
  });
});

describe("asset routes", () => {
  let app: EnclaveService;
  let base: string;
  let dataDir: string;
  let packId: string;
  let unrunId: string;
  let packSecret: string;

  const upload = async (variant: string) => {
    const dir = new URL(`${variant}/`, FIX);
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as { files: { name: string }[] };
    const form = new FormData();
    form.append("manifest", JSON.stringify(manifest));
    for (const f of manifest.files) form.append("files", new Blob([readFileSync(new URL(f.name, dir))]), f.name);
    return (await (await fetch(`${base}/packs`, { method: "POST", body: form })).json()) as { pack_id: string; pack_secret: string };
  };
  const call = (path: string, init: RequestInit & { key?: string | null } = {}) => {
    const { key = KEY, ...rest } = init;
    return fetch(`${base}${path}`, {
      ...rest,
      headers: { ...(key === null ? {} : { "x-api-key": key }), ...(rest.body ? { "content-type": "application/json" } : {}) },
    });
  };
  const put = (assetId: string, body: unknown, key: string | null = KEY) =>
    call(`/assets/${assetId}/latest`, { method: "PUT", body: JSON.stringify(body), key });

  beforeAll(async () => {
    const id = await createIdentity(mockDstack().client, CODE_HASH, { qe: memoryQe });
    dataDir = mkdtempSync(join(tmpdir(), "inquest-routes-"));
    const backend = new SealedPackStore(dataDir, randomBytes(32));
    app = await createEnclaveService({
      attestation: id.attestation,
      publish: async (pack_id) => ({ pack_id, action: "error", signatures: [] }),
      packs: { backend, apiKey: KEY, assets: await AssetIndex.open(memoryPersistence()) },
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const up = await upload("clean");
    packId = up.pack_id;
    packSecret = up.pack_secret;
    await fetch(`${base}/packs/${packId}/run`, { method: "POST" });
    unrunId = (await upload("clean")).pack_id;
  });
  afterAll(async () => {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("PUT then GET the latest pack for an asset, with the report's overall", async () => {
    const r = await put(ASSET, { pack_id: packId, source: { kind: "sample", name: "property-clean.zip" } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ asset_id: ASSET, latest: { pack_id: packId, source: { kind: "sample", name: "property-clean.zip" }, overall: "PASS" } });
    expect(((await (await call(`/assets/${ASSET}/latest`)).json()) as { latest: { pack_id: string } }).latest.pack_id).toBe(packId);
    const list = (await (await call("/assets/latest")).json()) as { assets: { asset_id: string }[] };
    expect(list.assets.map((a) => a.asset_id)).toEqual([ASSET]);
  });

  it("needs the API key on every route", async () => {
    for (const path of ["/assets/latest", `/assets/${ASSET}/latest`, `/packs/${packId}/bundle`]) {
      expect((await call(path, { key: null })).status).toBe(401);
      expect((await call(path, { key: "wrong" })).status).toBe(401);
    }
    expect((await put(ASSET, { pack_id: packId, source: { kind: "sample", name: "a.zip" } }, null)).status).toBe(401);
  });

  it("refuses a pack for another asset, an unrun or unknown pack, and a malformed body", async () => {
    const src = { kind: "upload", name: "x.zip" };
    expect((await put("INQ-IN-2026-0002", { pack_id: packId, source: src })).status).toBe(409);
    const unrun = await put(ASSET, { pack_id: unrunId, source: src });
    expect(unrun.status).toBe(409);
    expect(((await unrun.json()) as { error: string }).error).toBe("not_run");
    expect((await put(ASSET, { pack_id: `pk_${"0".repeat(32)}`, source: src })).status).toBe(404);
    expect((await put(ASSET, { pack_id: packId })).status).toBe(400);
    expect((await put(ASSET, { pack_id: packId, source: { kind: "sample", name: "../x" } })).status).toBe(400);
    expect((await put(ASSET, { pack_id: "nope", source: src })).status).toBe(400);
    expect((await put("bad id!", { pack_id: packId, source: src })).status).toBe(400);
  });

  it("GET /assets/{id}/latest is 404 for an asset with nothing recorded", async () => {
    expect((await call("/assets/INQ-IN-2026-0009/latest")).status).toBe(404);
  });

  it("GET /packs/{id}/bundle returns the manifest, the documents and the pack_secret", async () => {
    const r = await call(`/packs/${packId}/bundle`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const b = (await r.json()) as { pack_id: string; pack_secret: string; files: Record<string, string> };
    expect(b.pack_secret).toBe(packSecret);
    const manifest = JSON.parse(readFileSync(new URL("clean/manifest.json", FIX), "utf8")) as { files: { name: string }[] };
    expect(Object.keys(b.files).sort()).toEqual(["manifest.json", ...manifest.files.map((f) => f.name)].sort());
    const first = manifest.files[0]!.name;
    expect(Buffer.from(b.files[first]!, "base64").equals(readFileSync(new URL(`clean/${first}`, FIX)))).toBe(true);
  });

  it("GET /packs/{id}/bundle is 404 for an unknown pack", async () => {
    expect((await call(`/packs/pk_${"0".repeat(32)}/bundle`)).status).toBe(404);
    expect((await call("/packs/nope/bundle")).status).toBe(404);
  });
});
