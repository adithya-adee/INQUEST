// The Console's whole path, end to end and in-process: a sample zip -> safe unzip -> the real
// evidence API (listening on a random local port) -> report -> publish on the simulated chain ->
// the marketplace's require_verified. Chain mode runs the same intake against the enclave; that is
// exercised against the live local stack (docs/web-demo.md), not here.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "@inquest/evidence-api";
import { writeZip } from "@inquest/evidence-api/src/zip";
import { SimulatedAdapter } from "@/lib/server/chain/simulated";
import type { WebConfig } from "@/lib/server/config";
import { inspectZip } from "@/lib/server/intake";
import { MemoryStore } from "@/lib/server/state";
import { safeUnzip } from "@/lib/server/unzip";

const CINDERMAW = "INQ-CL-2026-0001";
const sample = (f: string) => readFile(new URL(`../../samples/${f}`, import.meta.url)).then((b) => new Uint8Array(b));

let app: Awaited<ReturnType<typeof buildApp>>;
let dataDir: string;
let cfg: WebConfig;
let store: MemoryStore;

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "inquest-web-flow-"));
  app = await buildApp({ apiKey: "k", packSecretKey: "test-pack-secret-key", codeHash: "0".repeat(40), dataDir, maxFileBytes: 10 * 1024 * 1024 });
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  cfg = { evidenceApiUrl: url, apiKey: "k", chain: "simulated", publish: "direct", state: "memory", repoRoot: "." };
  store = new MemoryStore();
});

afterAll(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

/** A simulated chain whose clock sits an hour after the report's as_of. */
const chainAt = (asOf: number) => new SimulatedAdapter(cfg, () => asOf + 3600);

describe("Console flow (simulated chain, real evidence API)", () => {
  it("clean zip: PASS, publish creates the stamp, the purchase is allowed", async () => {
    const r = await inspectZip(cfg, await sample("cindermaw-clean.zip"), { kind: "sample", file: "cindermaw-clean.zip" }, store);
    expect(r).toMatchObject({ assetId: CINDERMAW, known: true });
    expect(r.report.overall).toBe("PASS");
    expect((await store.current(CINDERMAW))?.packSecret).toMatch(/^[0-9a-f]+$/);
    const chain = chainAt(r.report.as_of);
    const pub = await chain.publish(r.packId);
    expect(pub.action).toBe("create");
    expect((await chain.getAttestation(CINDERMAW))?.overall).toBe("PASS");
    expect(await chain.checkGate(CINDERMAW)).toMatchObject({ ok: true });

    // forged slab, same chain: C03 fails, publish revokes, the purchase is blocked by the gate.
    const f = await inspectZip(cfg, await sample("cindermaw-forged-slab.zip"), { kind: "sample", file: "cindermaw-forged-slab.zip" }, store);
    expect(f.report.overall).toBe("FAIL");
    expect(f.report.checks.find((c) => c.id === "C03")?.status).toBe("failed");
    expect((await store.current(CINDERMAW))?.packId).toBe(f.packId);
    expect((await chain.publish(f.packId)).action).toBe("revoke");
    expect(await chain.getAttestation(CINDERMAW)).toBeNull();
    expect(await chain.checkGate(CINDERMAW)).toMatchObject({ ok: false, error: "AttestationMissing", code: 6000 });
  });

  it("a PDF changed after zipping: C01 fails (the file no longer matches its fingerprint)", async () => {
    const { files } = safeUnzip(await sample("cindermaw-clean.zip"));
    const name = [...files.keys()].find((n) => n.endsWith(".pdf"))!;
    const bytes = files.get(name)!.slice();
    bytes[bytes.length - 2] ^= 0x20; // one byte near the end
    files.set(name, bytes);
    const zip = writeZip([...files].map(([n, data]) => ({ name: n, data })));
    const r = await inspectZip(cfg, zip, { kind: "upload", name: "tampered.zip" }, store);
    expect(r.report.overall).toBe("FAIL");
    expect(r.report.checks.find((c) => c.id === "C01")?.status).toBe("failed");
  });

  it("an asset ID the catalogue doesn't list still gets its report", async () => {
    // The clean property pack, re-zipped with a manifest naming an asset ID no catalogue lists.
    const { files } = safeUnzip(await sample("property-clean.zip"));
    const m = JSON.parse(Buffer.from(files.get("manifest.json")!).toString("utf8")) as { asset_id: string };
    m.asset_id = "INQ-IN-2026-0099";
    files.set("manifest.json", new TextEncoder().encode(JSON.stringify(m)));
    const zip = writeZip([...files].map(([n, data]) => ({ name: n, data })));
    const r = await inspectZip(cfg, zip, { kind: "upload", name: "other-plot.zip" }, store);
    expect(r).toMatchObject({ assetId: "INQ-IN-2026-0099", known: false });
    expect(r.report.asset_id).toBe("INQ-IN-2026-0099");
    expect((await store.get("INQ-IN-2026-0099"))?.latest?.source).toEqual({ kind: "upload", name: "other-plot.zip" });
    expect(r.documents.length).toBe(5);
  });

  it("an unsafe zip never reaches the evidence API", async () => {
    await expect(inspectZip(cfg, new TextEncoder().encode("not a zip"), { kind: "upload", name: "x.zip" }, store)).rejects.toThrow(
      /isn't a zip we can open/,
    );
  });
});
