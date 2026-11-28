import { describe, expect, it } from "vitest";
import { ReportError, encodeAttestationData, parseReport, reportToFields, toHex, type PassReport } from "../src/index.js";
import { V, fixtureReport } from "./fixture.js";

describe("report -> fields", () => {
  it("PASS report maps to the fixture bytes and expiry", () => {
    const r = parseReport(fixtureReport());
    expect(r.overall).toBe("PASS");
    const { fields, expiry } = reportToFields(r as PassReport);
    expect(toHex(encodeAttestationData(fields))).toBe(V.data_hex);
    expect(expiry).toBe(BigInt(V.expiry));
  });

  it("accepts ISO-8601 UTC timestamps as unix seconds", () => {
    const r = parseReport({ ...fixtureReport(), as_of: "2026-11-28T00:00:00Z", expires_at: "2027-02-26T00:00:00Z" }) as PassReport;
    expect(r.as_of).toBe(V.fields.as_of);
    expect(r.expires_at).toBe(V.expiry);
  });

  it("accepts total_minor above 2^53 as a string", () => {
    const r = parseReport({ ...fixtureReport(), nav: { currency: "INR", total_minor: "18446744073709551615" } }) as PassReport;
    expect(r.nav.total_minor).toBe(18446744073709551615n);
  });
});

describe("report validation", () => {
  it.each([["inquest-report-v2"], ["inquest-report-v0"], [1], [null]])("refuses schema_version %j", (v) => {
    expect(() => parseReport({ ...fixtureReport(), schema_version: v })).toThrow(/unknown schema_version/);
  });

  it("refuses missing schema_version", () => {
    const r = fixtureReport();
    delete r.schema_version;
    expect(() => parseReport(r)).toThrow(ReportError);
  });

  it.each([null, "x", 42, []])("refuses non-object %j", (v) => {
    expect(() => parseReport(v)).toThrow(ReportError);
  });

  it("FAIL / REVIEW need only header fields", () => {
    for (const overall of ["FAIL", "REVIEW"] as const) {
      expect(parseReport({ schema_version: "inquest-report-v1", asset_id: "INQ-1", overall })).toEqual({
        schema_version: "inquest-report-v1",
        asset_id: "INQ-1",
        overall,
      });
    }
  });

  it("refuses unknown overall and bad asset_id", () => {
    expect(() => parseReport({ ...fixtureReport(), overall: "OK" })).toThrow(ReportError);
    expect(() => parseReport({ ...fixtureReport(), asset_id: "inq-lower" })).toThrow(ReportError);
  });

  it.each<[string, unknown]>([
    ["tier", 0],
    ["tier", 5],
    ["checks_bitmap", -1],
    ["checks_bitmap", 1.5],
    ["evidence_root", "00".repeat(31)],
    ["evidence_root", "AB".repeat(32)],
    ["inputs_hash", "zz".repeat(32)],
    ["code_hash", "abc"],
    ["as_of", 1.5],
    ["as_of", "2026-02-30T00:00:00Z"],
    ["expires_at", "2027-02-26T00:00:00.123Z"],
    ["method_version", ""],
    ["nav", { currency: "INR", total_minor: 1.5 }],
    ["nav", { currency: "INR", total_minor: "18446744073709551616" }],
    ["nav", { currency: "INR", total_minor: "-1" }],
    ["nav", { currency: "inr", total_minor: "1" }],
  ])("PASS refuses %s = %j", (k, v) => {
    expect(() => parseReport({ ...fixtureReport(), [k]: v })).toThrow(ReportError);
  });

  it("PASS refuses missing attested fields", () => {
    const r = fixtureReport();
    delete r.evidence_root;
    expect(() => parseReport(r)).toThrow(ReportError);
  });

  it("PASS refuses expires_at <= as_of and expires_at 0", () => {
    expect(() => parseReport({ ...fixtureReport(), expires_at: V.fields.as_of })).toThrow(/after as_of/);
    expect(() => parseReport({ ...fixtureReport(), as_of: -10, expires_at: 0 })).toThrow(/never 0/);
  });
});
