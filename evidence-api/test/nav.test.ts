// NAV arithmetic and FX handling (plan §3.4, §6.1 "NAV").
// FX policy: NAV stays in the pack's own currency. fx_rate_e8 is validated as a
// positive safe integer and carried through to the report unchanged; no conversion.
import { describe, it, expect, beforeAll } from "vitest";
import { fileURLToPath } from "node:url";
import { loadPackDir, parseManifest, ManifestError, type Pack } from "../src/ingest.js";
import { runChecks } from "../src/checks.js";
import { computeNav } from "../src/nav.js";
import { runPipeline } from "../src/pipeline.js";

const OPTS = { packId: "pk_test", packSecret: Buffer.alloc(32, 9), codeHash: "abc1234" };
let clean: Pack;
beforeAll(async () => {
  clean = await loadPackDir(fileURLToPath(new URL("../../fixtures/packs/clean", import.meta.url)));
});

const withManifest = (p: Pack, patch: Partial<Pack["manifest"]>): Pack => ({ ...p, manifest: { ...p.manifest, ...patch } });

describe("fx_rate_e8", () => {
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2, "100000000", null])("manifest rejects %s", (fx) => {
    expect(() => parseManifest({ ...clean.manifest, fx_rate_e8: fx })).toThrow(ManifestError);
  });

  it("manifest without fx_rate_e8 is rejected", () => {
    const { fx_rate_e8: _, ...rest } = clean.manifest;
    expect(() => parseManifest(rest)).toThrow(/fx_rate_e8/);
  });

  it("is carried through unchanged and never converts NAV", () => {
    const fx = 8_345_670_000; // 83.4567 scaled by 1e8
    const base = runPipeline(clean, OPTS).report;
    const r = runPipeline(withManifest(clean, { fx_rate_e8: fx }), OPTS).report;
    expect(r.nav.fx_rate_e8).toBe(fx);
    expect(r.nav.currency).toBe("INR");
    expect(r.nav.total_minor).toBe(base.nav.total_minor);
    expect(r.nav.per_unit_minor).toBe(base.nav.per_unit_minor);
    expect(r.overall).toBe("PASS");
    // fx is part of the manifest, so it is bound by inputs_hash
    expect(r.inputs_hash).not.toBe(base.inputs_hash);
  });
});

describe("NAV arithmetic", () => {
  it("integer floor division with the remainder recorded", () => {
    const p: Pack = {
      ...withManifest(clean, { declared: { ...clean.manifest.declared, units: 7 } }),
      files: clean.files.map((f) =>
        f.doc_type === "unit_register" ? { ...f, fields: { ...f.fields, "Total Units": "7" } } : f),
    };
    const { nav } = computeNav(p, runChecks(p));
    expect(nav.total_minor).toBe(1_250_000_000);
    expect(nav.per_unit_minor).toBe(178_571_428);
    expect(nav.remainder_minor).toBe(4);
    expect(nav.per_unit_minor * nav.units + nav.remainder_minor).toBe(nav.total_minor);
    for (const v of Object.values(nav)) if (typeof v === "number") expect(Number.isInteger(v)).toBe(true);
  });

  it("an unverified input goes to unresolved and blocks PASS", () => {
    const p: Pack = {
      ...clean,
      files: clean.files.map((f) =>
        f.doc_type === "appraisal" ? { ...f, fields: { ...f.fields, "Valuation Date": "2024-01-01" } } : f),
    };
    const r = runPipeline(p, OPTS).report;
    expect(r.unresolved).toEqual(["N:appraised_value_minor"]);
    expect(r.overall).toBe("FAIL"); // C04 failed
  });
});
