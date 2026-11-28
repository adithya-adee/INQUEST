import { describe, it, expect, beforeAll } from "vitest";
import { fileURLToPath } from "node:url";
import { loadPackDir, type Pack } from "../src/ingest.js";
import { c04, c05, c06, runChecks } from "../src/checks.js";
import { runPipeline } from "../src/pipeline.js";
import { verifyProof, proofFor, hex } from "@inquest/core";

const dir = (v: string) => fileURLToPath(new URL(`../../fixtures/packs/${v}`, import.meta.url));
const VARIANTS: Record<string, string> = {
  corrupt_file: "C01", tampered_owner: "C02", wrong_asset: "C03", stale_appraisal: "C04",
  expired_insurance: "C05", undisclosed_lien: "C06", unit_mismatch: "C07",
};
const OPTS = { packId: "pk_test", packSecret: Buffer.alloc(32, 9), codeHash: "abc1234" };
const packs: Record<string, Pack> = {};
beforeAll(async () => {
  for (const v of ["clean", ...Object.keys(VARIANTS)]) packs[v] = await loadPackDir(dir(v));
});

const withField = (p: Pack, t: string, k: string, v: string): Pack => ({
  ...p,
  files: p.files.map((f) => (f.doc_type === t ? { ...f, fields: { ...f.fields, [k]: v } } : f)),
});

describe("clean pack", () => {
  it("every check verified, PASS, NAV correct", () => {
    const { report } = runPipeline(packs.clean, OPTS);
    expect(report.checks.map((c) => c.status)).toEqual(Array(7).fill("verified"));
    expect(report.overall).toBe("PASS");
    expect(report.checks_bitmap).toBe(127);
    expect(report.tier).toBe(3); // C01 (T4) excluded; C02-C07 are T3
    expect(report.nav).toMatchObject({ total_minor: 1250000000, units: 1000, per_unit_minor: 1250000, remainder_minor: 0 });
    expect(report.unresolved).toEqual([]);
  });
});

describe("each variant fails exactly its own check", () => {
  for (const [v, id] of Object.entries(VARIANTS)) {
    it(`${v} -> ${id}`, () => {
      const checks = runChecks(packs[v]);
      for (const c of checks) expect([c.id, c.status]).toEqual([c.id, c.id === id ? "failed" : "verified"]);
      expect(runPipeline(packs[v], OPTS).report.overall).toBe("FAIL");
    });
  }
});

describe("boundaries", () => {
  it("appraisal exactly 12 months old passes, one day older fails", () => {
    expect(c04(withField(packs.clean, "appraisal", "Valuation Date", "2025-11-28")).status).toBe("verified");
    expect(c04(withField(packs.clean, "appraisal", "Valuation Date", "2025-11-27")).status).toBe("failed");
  });
  it("insurance expiring on as_of passes, day before fails", () => {
    expect(c05(withField(packs.clean, "insurance", "Valid To", "2026-11-28")).status).toBe("verified");
    expect(c05(withField(packs.clean, "insurance", "Valid To", "2026-11-27")).status).toBe("failed");
  });
  it("liabilities 0.5% off passes, 0.51% fails", () => {
    expect(c06(withField(packs.clean, "liabilities", "Total Outstanding", "INR 2,512,500.00")).status).toBe("verified");
    expect(c06(withField(packs.clean, "liabilities", "Total Outstanding", "INR 2,512,750.00")).status).toBe("failed");
  });
  it("unreadable field -> manual_review -> REVIEW", () => {
    const p = withField(packs.clean, "insurance", "Valid To", "soon");
    expect(c05(p).status).toBe("manual_review");
    expect(runPipeline(p, OPTS).report.overall).toBe("REVIEW");
  });
});

describe("determinism + proofs", () => {
  it("same pack twice -> byte-identical report", () => {
    expect(JSON.stringify(runPipeline(packs.clean, OPTS).report)).toBe(JSON.stringify(runPipeline(packs.clean, OPTS).report));
  });
  it("different secret changes only the root", () => {
    const a = runPipeline(packs.clean, OPTS).report;
    const b = runPipeline(packs.clean, { ...OPTS, packSecret: Buffer.alloc(32, 1) }).report;
    expect({ ...a, evidence_root: "" }).toEqual({ ...b, evidence_root: "" });
    expect(a.evidence_root).not.toBe(b.evidence_root);
  });
  it("tampered pack changes inputs_hash", () => {
    expect(runPipeline(packs.tampered_owner, OPTS).report.inputs_hash).not.toBe(runPipeline(packs.clean, OPTS).report.inputs_hash);
  });
  it("every record proves against the root", () => {
    const { tree, report } = runPipeline(packs.clean, OPTS);
    for (const r of tree.records) expect(verifyProof(proofFor(tree, r.record_id), report.evidence_root)).toBe(true);
    expect(hex(tree.root)).toBe(report.evidence_root);
  });
});
