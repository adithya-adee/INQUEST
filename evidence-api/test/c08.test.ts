// C08 over the signed fixture packs, and the C08 status rules on hand-built packs.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadPackDir, type Pack, type PackFile } from "../src/ingest.js";
import { runPipeline } from "../src/pipeline.js";
import { SIGNED_DOCS, c08, withC08 } from "../src/c08.js";
import type { SignatureResult } from "../src/pdfsig.js";

const FIX = new URL("../../fixtures/", import.meta.url);
const dir = (v: string) => fileURLToPath(new URL(`packs/${v}`, FIX));
const OPTS = { packId: "pk_fixture", packSecret: Buffer.alloc(32, 7), codeHash: "abc1234" };
const SIGNED = ["signed_clean", "signed_modified_after_signing", "signed_untrusted", "signed_wrong_digest"];
const packs: Record<string, Pack> = {};
beforeAll(async () => {
  for (const v of ["clean", "tampered_owner", ...SIGNED]) packs[v] = await loadPackDir(dir(v));
});
const c08Of = (v: string) => runPipeline(packs[v], OPTS).report.checks.find((c) => c.id === "C08");

describe("signed fixture packs", () => {
  it("signed_clean: C08 verified, PASS, tier 3, bitmap 255", () => {
    const { report } = runPipeline(packs.signed_clean, OPTS);
    expect(report.overall).toBe("PASS");
    expect(report.tier).toBe(3); // C08 is T1 but not required: tier unchanged
    expect(report.checks_bitmap).toBe(255);
    expect(report.checks.map((c) => [c.id, c.status])).toEqual(
      ["C01", "C02", "C03", "C04", "C05", "C06", "C07", "C08"].map((id) => [id, "verified"]));
    expect(c08Of("signed_clean")).toEqual({
      id: "C08", name: "pdf_signatures", status: "verified", tier: 1, required: false,
      detail: 'title.pdf: valid, signer CN="Synthetic Land Registry"; appraisal.pdf: valid, signer CN="Synthetic Valuer"; '
        + 'insurance.pdf: valid, signer CN="Synthetic Insurer"',
    });
  });
  for (const [v, file, reason] of [
    ["signed_modified_after_signing", "insurance.pdf", /modified after signing/],
    ["signed_untrusted", "appraisal.pdf", /untrusted: chain from "Synthetic Valuer"/],
    ["signed_wrong_digest", "appraisal.pdf", /messageDigest does not match/],
  ] as const) {
    it(`${v}: C08 failed on ${file}, overall FAIL, every other check verified, bitmap 127`, () => {
      const { report } = runPipeline(packs[v], OPTS);
      expect(report.overall).toBe("FAIL");
      expect(report.tier).toBe(3);
      expect(report.checks_bitmap).toBe(127);
      for (const c of report.checks) expect([c.id, c.status]).toEqual([c.id, c.id === "C08" ? "failed" : "verified"]);
      const d = c08Of(v)!.detail;
      expect(d).toMatch(reason);
      expect(d).toContain(`${file}: invalid`);
    });
  }
  it("unsigned packs: no C08 in the report, results as before C08", () => {
    for (const v of ["clean", "tampered_owner"]) {
      const { report } = runPipeline(packs[v], OPTS);
      expect(report.checks.map((c) => c.id)).toEqual(["C01", "C02", "C03", "C04", "C05", "C06", "C07"]);
      expect(c08(packs[v])).toMatchObject({ status: "not_checked", detail: "No signatures on title, appraisal, insurance" });
    }
    expect(runPipeline(packs.clean, OPTS).report).toMatchObject({ overall: "PASS", tier: 3, checks_bitmap: 127 });
  });
  it("committed report fixtures are unchanged by C08", () => {
    for (const [v, f] of [["clean", "report_pass.json"], ["tampered_owner", "report_fail_c02.json"]]) {
      const fixture = JSON.parse(readFileSync(new URL(f, FIX), "utf8"));
      const fresh = runPipeline(packs[v], { ...OPTS, codeHash: fixture.code_hash }).report;
      expect(JSON.stringify(fresh, null, 2) + "\n").toBe(readFileSync(new URL(f, FIX), "utf8"));
    }
  });
  it("deterministic: ingest + run twice gives byte-identical reports", async () => {
    for (const v of SIGNED) {
      const again = runPipeline(await loadPackDir(dir(v)), OPTS).report;
      expect(JSON.stringify(again)).toBe(JSON.stringify(runPipeline(packs[v], OPTS).report));
    }
  });
});

describe("C08 status rules", () => {
  const ok: SignatureResult = { valid: true, reason: "ok", signer_cn: "Issuer", sub_filter: "ETSI.CAdES.detached" };
  const bad: SignatureResult = { ...ok, valid: false, reason: "untrusted: x" };
  const withSigs = (p: Pack, sigs: Partial<Record<PackFile["doc_type"], SignatureResult[]>>): Pack => ({
    ...p, files: p.files.map((f) => ({ ...f, signatures: sigs[f.doc_type] ?? [] })),
  });
  it("real_estate expects title, appraisal and insurance", () => {
    expect(SIGNED_DOCS.real_estate).toEqual(["title", "appraisal", "insurance"]);
  });
  it("all three signed and valid -> verified", () => {
    expect(c08(withSigs(packs.clean, { title: [ok], appraisal: [ok], insurance: [ok] })).status).toBe("verified");
  });
  it("some signed, all valid -> manual_review, kept in the report, overall unaffected", () => {
    const p = withSigs(packs.clean, { title: [ok], appraisal: [ok] });
    const r = c08(p);
    expect(r.status).toBe("manual_review");
    expect(r.detail).toContain("insurance.pdf: unsigned");
    const { report } = runPipeline(p, OPTS);
    expect(report.checks.at(-1)!.id).toBe("C08");
    expect(report.overall).toBe("PASS");
    expect(report.checks_bitmap).toBe(127);
  });
  it("an invalid signature on any document, even one not in SIGNED_DOCS -> failed", () => {
    expect(c08(withSigs(packs.clean, { title: [ok], appraisal: [ok], insurance: [ok, bad] })).status).toBe("failed");
    const p = withSigs(packs.clean, { liabilities: [bad] });
    expect(c08(p)).toMatchObject({ status: "failed", detail: expect.stringContaining('liabilities.pdf: invalid (untrusted: x), signer CN="Issuer"') });
    expect(runPipeline(p, OPTS).report.overall).toBe("FAIL");
  });
  it("only a document outside SIGNED_DOCS signed (validly) -> not_checked", () => {
    expect(c08(withSigs(packs.clean, { liabilities: [ok] })).status).toBe("not_checked");
  });
  it("a missing document is not signed", () => {
    const p = withSigs(packs.clean, { title: [ok], appraisal: [ok], insurance: [ok] });
    const q = { ...p, files: p.files.map((f) => (f.doc_type === "insurance" ? { ...f, actual_sha256: null, signatures: undefined } : f)) };
    expect(c08(q)).toMatchObject({ status: "manual_review", detail: expect.stringContaining("insurance.pdf: missing") });
  });
  it("asset type without a signature policy -> not_checked, left out", () => {
    const p = { ...packs.signed_clean, manifest: { ...packs.signed_clean.manifest, asset_type: "other" as "real_estate" } };
    expect(c08(p)).toMatchObject({ status: "not_checked", detail: "No signature policy for asset type other" });
    expect(withC08([], p)).toEqual([]);
  });
});
