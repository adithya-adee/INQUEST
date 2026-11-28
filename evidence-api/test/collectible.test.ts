// Collectibles: same guarantees as real estate (each variant fails exactly its own check,
// boundaries, determinism, proofs, replay, API), in the same seven check slots.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { Report, hex, proofFor, verifyProof } from "@inquest/core";
import { loadPackDir, parseManifest, ManifestError, type Pack } from "../src/ingest.js";
import { runChecks, runRealEstateChecks } from "../src/checks.js";
import { c03, c04, c05, c06, c07, PRICE_FRESH_DAYS } from "../src/collectible.js";
import { runPipeline } from "../src/pipeline.js";
import { buildApp, type AppConfig } from "../src/app.js";
import { main, type CliDeps } from "../src/cli.js";
import type { ReplayResult } from "../src/replay/replay.js";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const rel = (card: string, v: string) => `fixtures/collectibles/${card}/${v}`;
const dir = (card: string, v: string) => join(REPO, rel(card, v));
const VARIANTS: Record<string, string> = {
  corrupt_file: "C01", owner_mismatch: "C02", forged_slab: "C03", stale_price: "C04",
  expired_insurance: "C05", undisclosed_lien: "C06", share_mismatch: "C07",
};
const OPTS = { packId: "pk_test", packSecret: Buffer.alloc(32, 9), codeHash: "abc1234" };
const packs: Record<string, Pack> = {};
let pebble: Pack;
let realEstate: Pack;
beforeAll(async () => {
  for (const v of ["clean", ...Object.keys(VARIANTS)]) packs[v] = await loadPackDir(dir("cindermaw", v));
  pebble = await loadPackDir(dir("pebblewhisk", "clean"));
  realEstate = await loadPackDir(join(REPO, "fixtures/packs/clean"));
});

const withField = (p: Pack, t: string, k: string, v: string): Pack => ({
  ...p,
  files: p.files.map((f) => (f.doc_type === t ? { ...f, fields: { ...f.fields, [k]: v } } : f)),
});
const withDeclared = (p: Pack, patch: Partial<Pack["manifest"]["declared"]>): Pack =>
  ({ ...p, manifest: { ...p.manifest, declared: { ...p.manifest.declared, ...patch } } });

describe("clean collectible packs", () => {
  it("holographic card: every check verified, PASS, NAV in USD cents", () => {
    const { report } = runPipeline(packs.clean, OPTS);
    expect(report.checks.map((c) => c.status)).toEqual(Array(7).fill("verified"));
    expect(report.overall).toBe("PASS");
    expect(report.checks_bitmap).toBe(127);
    expect(report.tier).toBe(3);
    expect(report.nav).toMatchObject({ currency: "USD", total_minor: 4_800_000, units: 400, per_unit_minor: 12_000, remainder_minor: 0 });
    expect(report.unresolved).toEqual([]);
  });

  it("ordinary card for the marketplace: PASS", () => {
    const { report } = runPipeline(pebble, OPTS);
    expect(report.overall).toBe("PASS");
    expect(report.asset_id).toBe("INQ-CL-2026-0002");
    expect(report.nav).toMatchObject({ total_minor: 120_000, units: 100, per_unit_minor: 1_200 });
  });
});

describe("same seven slots as real estate", () => {
  it("IDs, tiers and required flags match; only names may differ", () => {
    const shape = (cs: ReturnType<typeof runChecks>) => cs.map(({ id, tier, required }) => ({ id, tier, required }));
    expect(shape(runChecks(packs.clean))).toEqual(shape(runChecks(realEstate)));
    expect(runChecks(packs.clean).map((c) => c.name)).toEqual([
      "transit_integrity", "owner_match", "certificate_match", "price_fresh",
      "vault_insurance_valid", "lien_match", "share_register_match",
    ]);
  });

  it("runChecks dispatches on asset_type; real-estate checks don't apply to a card", () => {
    expect(runChecks(realEstate)).toEqual(runRealEstateChecks(realEstate));
    expect(runRealEstateChecks(packs.clean)[0]).toMatchObject({ id: "C01", status: "failed" });
  });
});

describe("each collectible variant fails exactly its own check", () => {
  for (const [v, id] of Object.entries(VARIANTS)) {
    it(`${v} -> ${id}`, () => {
      const checks = runChecks(packs[v]);
      for (const c of checks) expect([c.id, c.status]).toEqual([c.id, c.id === id ? "failed" : "verified"]);
      const { report } = runPipeline(packs[v], OPTS);
      expect(report.overall).toBe("FAIL");
      expect(report.checks_bitmap).toBe(127 & ~(1 << (Number(id.slice(1)) - 1)));
    });
  }

  it("forged_slab names both certificate numbers in the reason", () => {
    const c = runChecks(packs.forged_slab).find((x) => x.id === "C03")!;
    expect(c.detail).toContain("VLG-48213970");
    expect(c.detail).toContain("VLG-48213907");
  });
});

describe("collectible boundaries", () => {
  it(`price appraisal exactly ${PRICE_FRESH_DAYS} days old passes, one day older fails`, () => {
    expect(c04(withField(packs.clean, "price_appraisal", "Appraisal Date", "2026-08-30")).status).toBe("verified");
    expect(c04(withField(packs.clean, "price_appraisal", "Appraisal Date", "2026-08-29")).status).toBe("failed");
  });
  it("appraisal dated after as_of fails", () => {
    expect(c04(withField(packs.clean, "price_appraisal", "Appraisal Date", "2026-11-29")).status).toBe("failed");
  });
  it("vault insurance expiring on as_of passes, day before fails; starting after as_of fails", () => {
    expect(c05(withField(packs.clean, "vault_insurance", "Valid To", "2026-11-28")).status).toBe("verified");
    expect(c05(withField(packs.clean, "vault_insurance", "Valid To", "2026-11-27")).status).toBe("failed");
    expect(c05(withField(packs.clean, "vault_insurance", "Valid From", "2026-11-29")).status).toBe("failed");
  });
  it("no declared lien: exactly 0 passes, one cent fails", () => {
    expect(c06(withField(packs.clean, "lien_statement", "Total Encumbrances", "USD 0.00")).status).toBe("verified");
    expect(c06(withField(packs.clean, "lien_statement", "Total Encumbrances", "USD 0.01")).status).toBe("failed");
  });
  it("declared lien: 0.5% off passes, 0.51% fails", () => {
    const p = withDeclared(packs.clean, { liabilities_minor: 1_000_000 }); // USD 10,000.00
    expect(c06(withField(p, "lien_statement", "Total Encumbrances", "USD 10,050.00")).status).toBe("verified");
    expect(c06(withField(p, "lien_statement", "Total Encumbrances", "USD 10,051.00")).status).toBe("failed");
  });
  it("money in the wrong currency is unreadable -> manual_review", () => {
    expect(c06(withField(packs.clean, "lien_statement", "Total Encumbrances", "INR 0.00")).status).toBe("manual_review");
  });
  it("card identity mismatch (set or card number) fails C03", () => {
    expect(c03(withField(packs.clean, "vault_receipt", "Card No", "015/150")).detail).toMatch(/Card identity mismatch/);
    expect(c03(withField(packs.clean, "purchase_invoice", "Set", "Stormglass Genesis")).status).toBe("failed");
  });
  it("asset ID mismatch on the share register fails C03", () => {
    expect(c03(withField(packs.clean, "share_register", "Asset ID", "INQ-CL-2026-0002")).detail).toMatch(/Asset ID mismatch/);
  });
  it("missing certificate number -> manual_review", () => {
    expect(c03(withField(packs.clean, "vault_receipt", "Certificate No", "")).status).toBe("manual_review");
  });
  it("unreadable share count -> manual_review -> REVIEW", () => {
    const p = withField(packs.clean, "share_register", "Total Shares", "four hundred");
    expect(c07(p).status).toBe("manual_review");
    expect(runPipeline(p, OPTS).report.overall).toBe("REVIEW");
  });
});

describe("collectible determinism + proofs", () => {
  it("same pack twice -> byte-identical report", () => {
    expect(JSON.stringify(runPipeline(packs.clean, OPTS).report)).toBe(JSON.stringify(runPipeline(packs.clean, OPTS).report));
  });
  it("different secret changes only the root", () => {
    const a = runPipeline(packs.clean, OPTS).report;
    const b = runPipeline(packs.clean, { ...OPTS, packSecret: Buffer.alloc(32, 1) }).report;
    expect({ ...a, evidence_root: "" }).toEqual({ ...b, evidence_root: "" });
    expect(a.evidence_root).not.toBe(b.evidence_root);
  });
  it("forged slab changes inputs_hash", () => {
    expect(runPipeline(packs.forged_slab, OPTS).report.inputs_hash).not.toBe(runPipeline(packs.clean, OPTS).report.inputs_hash);
  });
  it("every record proves against the root; record IDs follow the real-estate scheme", () => {
    const { tree, report } = runPipeline(packs.clean, OPTS);
    for (const r of tree.records) expect(verifyProof(proofFor(tree, r.record_id), report.evidence_root)).toBe(true);
    expect(hex(tree.root)).toBe(report.evidence_root);
    const ids = tree.records.map((r) => r.record_id);
    expect(ids).toContain("C:C03");
    expect(ids).toContain("F:grading_certificate.pdf");
    expect(ids).toEqual(expect.arrayContaining(["N:appraised_value_minor", "N:liabilities_minor", "N:units"]));
  });
});

describe("manifest asset_type", () => {
  it("accepts a collectible manifest", () => {
    expect(parseManifest(packs.clean.manifest).asset_type).toBe("collectible");
  });
  it("rejects an unknown asset_type", () => {
    expect(() => parseManifest({ ...packs.clean.manifest, asset_type: "vehicle" })).toThrow(ManifestError);
  });
  it("rejects a document type that belongs to the other asset type", () => {
    const m = packs.clean.manifest;
    expect(() => parseManifest({ ...m, files: [{ ...m.files[0], doc_type: "title" }, ...m.files.slice(1)] }))
      .toThrow(/title is not a collectible document/);
    const r = realEstate.manifest;
    expect(() => parseManifest({ ...r, files: [{ ...r.files[0], doc_type: "vault_receipt" }, ...r.files.slice(1)] }))
      .toThrow(/vault_receipt is not a real_estate document/);
  });
});

describe("collectibles through the API", () => {
  let app: FastifyInstance;
  let cfg: AppConfig;
  beforeAll(async () => {
    cfg = { apiKey: "k", packSecretKey: "test-pack-secret-key", codeHash: "abc1234", dataDir: await mkdtemp(join(tmpdir(), "inquest-cl-")), maxFileBytes: 64 * 1024 };
    app = await buildApp(cfg);
  });
  afterAll(async () => {
    await app.close();
    await rm(cfg.dataDir, { recursive: true, force: true });
  });
  async function uploadAndRun(v: string) {
    const d = dir("cindermaw", v);
    const manifest = await readFile(join(d, "manifest.json"), "utf8");
    const form = new FormData();
    form.append("manifest", manifest);
    for (const f of JSON.parse(manifest).files as { name: string }[]) form.append("files", new Blob([await readFile(join(d, f.name))]), f.name);
    const up = await app.inject({ method: "POST", url: "/packs", payload: form });
    expect(up.statusCode).toBe(201);
    const r = await app.inject({ method: "POST", url: `/packs/${up.json().pack_id}/run` });
    expect(r.statusCode).toBe(200);
    return Report.parse(r.json());
  }
  it("clean card -> PASS", async () => {
    expect((await uploadAndRun("clean")).overall).toBe("PASS");
  });
  it("forged slab -> FAIL on C03", async () => {
    const report = await uploadAndRun("forged_slab");
    expect(report.overall).toBe("FAIL");
    expect(report.checks.find((c) => c.id === "C03")?.status).toBe("failed");
  });
});

describe("collectible replay", () => {
  const SECRET = "ab".repeat(32);
  const HEAD = "5e2b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b";
  let tmp: string, reportFile: string;
  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), "inquest-cl-replay-"));
    const { report } = runPipeline(packs.clean, { packId: "pk_a", packSecret: Buffer.from(SECRET, "hex"), codeHash: HEAD });
    reportFile = join(tmp, "r.json");
    await writeFile(reportFile, JSON.stringify(report));
  });
  afterAll(() => rm(tmp, { recursive: true, force: true }));
  async function replay(v: string) {
    let out = "";
    const deps: CliDeps = { git: { head: () => HEAD, dirty: () => [] }, out: (s) => (out += s), err: () => {}, cwd: REPO };
    const code = await main(["replay", "--pack", rel("cindermaw", v), "--secret", SECRET, "--asset", "INQ-CL-2026-0001",
      "--source", "local", "--report", reportFile, "--json"], deps);
    return { code, r: JSON.parse(out) as ReplayResult };
  }
  it("clean card vs its own report: every field matches", async () => {
    const { code, r } = await replay("clean");
    expect(r.fields.filter((f) => !f.match)).toEqual([]);
    expect(code).toBe(0);
  });
  it("forged slab vs the clean report: inputs_hash and overall mismatch", async () => {
    const { code, r } = await replay("forged_slab");
    const bad = r.fields.filter((f) => !f.match).map((f) => f.field);
    expect(bad).toContain("inputs_hash");
    expect(bad).toContain("overall");
    expect(code).toBe(1);
  });
});
