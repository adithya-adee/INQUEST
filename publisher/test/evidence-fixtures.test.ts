// Cross-team contract: the publisher must accept Engineer A's committed report
// fixtures (fixtures/report_*.json, produced by evidence-api).
import { readFileSync } from "node:fs";
import { Report } from "../src/core.js";
import { describe, expect, it } from "vitest";
import { parseReport, reportToFields, type PassReport } from "../src/report.js";

const load = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));

describe("evidence-api report fixtures", () => {
  it("parses report_pass.json and maps it to attestation fields", () => {
    const raw = load("report_pass.json");
    const r = parseReport(raw);
    expect(r).toEqual(Report.parse(raw));
    expect(r.overall).toBe("PASS");
    const { fields, expiry } = reportToFields(r as PassReport);
    expect(fields.tier).toBe(3);
    expect(fields.nav_total_minor).toBe(1_250_000_000n);
    expect(fields.code_hash).toMatch(/^[0-9a-f]{40}$/); // pinned to the commit that generated the fixture
    expect(expiry).toBe(1_803_600_000n);
  });

  it("parses report_fail_c02.json as a non-PASS report", () => {
    expect(parseReport(load("report_fail_c02.json")).overall).toBe("FAIL");
  });
});
