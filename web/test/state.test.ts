// The state store across instances: two BackendStores (two web instances, e.g. two Vercel function
// instances) against one real enclave service on a random local port. What one records, the other
// reads: the latest pack, its report, files and pack_secret (for Replay), and the enclave's own
// publish record. The memory store keeps the same interface in one process.
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Report } from "@inquest/core";
import { AssetIndex, memoryPersistence, recordingPublish } from "../../enclave/src/asset-index";
import { createIdentity } from "../../enclave/src/identity";
import { SealedPackStore } from "../../enclave/src/sealed-store";
import { createEnclaveService, type EnclaveService } from "../../enclave/src/service";
import { CODE_HASH, memoryQe, mockDstack } from "../../enclave/test/helpers";
import type { WebConfig } from "@/lib/server/config";
import { EvidenceApiError, formFromFiles, inspectForm } from "@/lib/server/evidence";
import { inspectZip } from "@/lib/server/intake";
import { BackendStore, MemoryStore, type CurrentPack } from "@/lib/server/state";
import { safeUnzip } from "@/lib/server/unzip";

const KEY = "web-test-api-key";
const CINDERMAW = "INQ-CL-2026-0001";
const sample = (f: string) => new Uint8Array(readFileSync(new URL(`../../samples/${f}`, import.meta.url)));

let app: EnclaveService;
let dataDir: string;
let cfg: WebConfig;
let index: AssetIndex;
let publish: (packId: string) => Promise<unknown>;

beforeAll(async () => {
  const id = await createIdentity(mockDstack().client, CODE_HASH, { qe: memoryQe });
  dataDir = mkdtempSync(join(tmpdir(), "inquest-web-state-"));
  const backend = new SealedPackStore(dataDir, randomBytes(32));
  index = await AssetIndex.open(memoryPersistence());
  // A stand-in publisher: the real one needs a chain. It revokes, as for a FAIL report.
  publish = recordingPublish(async (pack_id) => {
    const r = await backend.report(pack_id);
    return { pack_id, action: r?.overall === "PASS" ? "create" : "revoke", signatures: ["sig"], asset_id: r?.asset_id ?? "", attestation: "att" };
  }, index);
  app = await createEnclaveService({ attestation: id.attestation, publish: async (p) => (await publish(p)) as never, packs: { backend, apiKey: KEY, assets: index } });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  cfg = { evidenceApiUrl: url, apiKey: KEY, chain: "chain", publish: "enclave", state: "backend", repoRoot: "." };
});

afterAll(async () => {
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("BackendStore (state on the enclave)", () => {
  it("a pack inspected on one instance is the latest on another, with its files and pack_secret", async () => {
    const first = new BackendStore(cfg);
    const second = new BackendStore(cfg);
    const r = await inspectZip(cfg, sample("cindermaw-clean.zip"), { kind: "sample", file: "cindermaw-clean.zip" }, first);
    expect(r.assetId).toBe(CINDERMAW);

    expect((await second.get(CINDERMAW))?.latest).toEqual({ packId: r.packId, source: { kind: "sample", file: "cindermaw-clean.zip" }, overall: "PASS" });
    expect([...(await second.list()).keys()]).toEqual([CINDERMAW]);
    const current = (await second.current(CINDERMAW))!;
    expect(current.packId).toBe(r.packId);
    expect(current.report.evidence_root).toBe(r.report.evidence_root);
    expect(current.packSecret).toMatch(/^[0-9a-f]{64}$/);
    expect([...current.files.keys()]).toContain("manifest.json");
    expect(r.documents.map((d) => d.name)).toEqual([...current.files.keys()].filter((n) => n !== "manifest.json").sort());
  });

  it("uploads keep their name; the latest inspect wins", async () => {
    const s = new BackendStore(cfg);
    const r = await inspectZip(cfg, sample("cindermaw-forged-slab.zip"), { kind: "upload", name: "my forged.zip" }, s);
    expect((await new BackendStore(cfg).get(CINDERMAW))?.latest).toEqual({ packId: r.packId, source: { kind: "upload", name: "my forged.zip" }, overall: "FAIL" });
  });

  it("the enclave's publish record is visible to every instance (revoked, not never published)", async () => {
    const s = new BackendStore(cfg);
    const packId = (await s.get(CINDERMAW))!.latest!.packId;
    await s.recordPublish(); // a no-op: the enclave records its own publishes
    expect((await s.get(CINDERMAW))?.published ?? null).toBeNull();
    await publish(packId);
    expect((await new BackendStore(cfg).get(CINDERMAW))?.published).toEqual({ packId, action: "revoke" });
  });

  it("an asset with nothing recorded: get and current are null", async () => {
    const s = new BackendStore(cfg);
    expect(await s.get("INQ-CL-2026-0002")).toBeNull();
    expect(await s.current("INQ-CL-2026-0002")).toBeNull();
  });

  it("a wrong API key fails loudly, with the enclave's 401", async () => {
    const s = new BackendStore({ ...cfg, apiKey: "wrong" });
    await expect(s.list()).rejects.toMatchObject({ status: 401 });
    await expect(s.get(CINDERMAW)).rejects.toBeInstanceOf(EvidenceApiError);
  });

  it("a backend without /assets routes says so (a plain evidence API, or an older enclave)", async () => {
    const old = (async () => Response.json({ error: "not_found", message: "Route GET:/assets/latest not found" }, { status: 404 })) as typeof fetch;
    await expect(new BackendStore(cfg, old).list()).rejects.toThrow(/has no \/assets routes/);
  });

  it("recording a pack for the wrong asset is refused by the enclave", async () => {
    const res = await inspectForm(cfg, formFromFiles(safeUnzip(sample("pebblewhisk-clean.zip")).files));
    const pack: CurrentPack = { packId: res.packId, source: { kind: "upload", name: "p.zip" }, files: new Map(), packSecret: res.packSecret, report: res.report as Report };
    await expect(new BackendStore(cfg).recordInspected(CINDERMAW, pack)).rejects.toMatchObject({ status: 409 });
  });
});

describe("MemoryStore (one process)", () => {
  const pack = (packId: string): CurrentPack => ({
    packId,
    source: { kind: "upload", name: "a.zip" },
    files: new Map([["manifest.json", new Uint8Array([123, 125])]]),
    packSecret: "ab",
    report: { asset_id: CINDERMAW, overall: "PASS" } as Report,
  });

  it("keeps the latest pack and the last publish, and clears both", async () => {
    const s = new MemoryStore();
    await s.recordInspected(CINDERMAW, pack("pk_1"));
    await s.recordInspected(CINDERMAW, pack("pk_2"));
    await s.recordPublish(CINDERMAW, { packId: "pk_2", action: "create" });
    expect(await s.get(CINDERMAW)).toEqual({
      latest: { packId: "pk_2", source: { kind: "upload", name: "a.zip" }, overall: "PASS" },
      published: { packId: "pk_2", action: "create" },
    });
    expect((await s.current(CINDERMAW))?.packSecret).toBe("ab");
    await s.clear();
    expect(await s.get(CINDERMAW)).toBeNull();
    expect((await s.list()).size).toBe(0);
  });

  it("is not shared: another instance has nothing", async () => {
    const a = new MemoryStore();
    await a.recordInspected(CINDERMAW, pack("pk_1"));
    expect(await new MemoryStore().current(CINDERMAW)).toBeNull();
  });
});

describe("the API key on every backend call", () => {
  const seen: { path: string; key: string | null }[] = [];
  const recording = (async (url: string | URL, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    seen.push({ path: new URL(String(url)).pathname, key: h.get("x-api-key") });
    return Response.json({ pack_id: "pk_1", pack_secret: "00", asset_id: CINDERMAW, assets: [] });
  }) as typeof fetch;

  it("upload, run, report, proof and the /assets routes all send x-api-key when API_KEY is set", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = recording;
    try {
      const c: WebConfig = { evidenceApiUrl: "http://backend.test", apiKey: "k1", chain: "chain", publish: "enclave", state: "backend", repoRoot: "." };
      await inspectForm(c, formFromFiles(safeUnzip(sample("cindermaw-clean.zip")).files));
      await new BackendStore(c, recording).list();
      const { fetchProof } = await import("@/lib/server/evidence");
      await fetchProof(c, "pk_1", "C:C03");
    } finally {
      globalThis.fetch = real;
    }
    expect(seen.map((s) => s.path)).toEqual(["/packs", "/packs/pk_1/run", "/assets/latest", "/packs/pk_1/proof/C%3AC03"]);
    expect(seen.every((s) => s.key === "k1")).toBe(true);
  });

  it("without API_KEY, uploads still go out (a local evidence API), and keyed routes refuse", async () => {
    seen.length = 0;
    const real = globalThis.fetch;
    globalThis.fetch = recording;
    try {
      const c: WebConfig = { evidenceApiUrl: "http://backend.test", apiKey: "", chain: "simulated", publish: "direct", state: "memory", repoRoot: "." };
      await inspectForm(c, formFromFiles(safeUnzip(sample("cindermaw-clean.zip")).files));
      await expect(new BackendStore(c, recording).list()).rejects.toMatchObject({ code: "no_api_key" });
    } finally {
      globalThis.fetch = real;
    }
    expect(seen.map((s) => s.key)).toEqual([null, null]);
  });
});

describe("BackendStore against an enclave that requires the key for writes", () => {
  it("inspects and records through the write gate", async () => {
    const id = await createIdentity(mockDstack().client, CODE_HASH, { qe: memoryQe });
    const dir = mkdtempSync(join(tmpdir(), "inquest-web-writeauth-"));
    const svc = await createEnclaveService({
      attestation: id.attestation,
      publish: async (pack_id) => ({ pack_id, action: "error", signatures: [] }),
      packs: { backend: new SealedPackStore(dir, randomBytes(32)), apiKey: KEY, requireApiKeyForWrites: true, assets: await AssetIndex.open(memoryPersistence()) },
    });
    try {
      await svc.listen({ port: 0, host: "127.0.0.1" });
      const url = `http://127.0.0.1:${(svc.server.address() as AddressInfo).port}`;
      const c: WebConfig = { ...cfg, evidenceApiUrl: url };
      const r = await inspectZip(c, sample("cindermaw-clean.zip"), { kind: "sample", file: "cindermaw-clean.zip" }, new BackendStore(c));
      expect((await new BackendStore(c).get(CINDERMAW))?.latest?.packId).toBe(r.packId);
      await expect(inspectZip({ ...c, apiKey: "" }, sample("cindermaw-clean.zip"), { kind: "sample", file: "cindermaw-clean.zip" }, new MemoryStore())).rejects.toMatchObject({ status: 401 });
    } finally {
      await svc.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
