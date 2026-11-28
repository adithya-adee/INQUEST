import { describe, expect, it } from "vitest";
import { ReportError, assetHash, encodeAttestationData, parseReport, reportToFields, toHex, type PassReport } from "../src/index.js";
import { assetHash as coreAssetHash } from "../../packages/core/src/hash.js";
import { V, fixtureNav, fixtureReport, fixtureVerdict } from "./fixture.js";

describe("report -> fields", () => {
  it("PASS report maps to the fixture bytes and expiry", () => {
    const r = parseReport(fixtureReport());
    expect(r.overall).toBe("PASS");
    const { fields, expiry } = reportToFields(r as PassReport);
    expect(toHex(encodeAttestationData(fields))).toBe(V.data_hex);
    expect(expiry).toBe(BigInt(V.expiry));
  });

  it("accepts the largest safe-integer NAV", () => {
    const r = parseReport({ ...fixtureReport(), nav: fixtureNav(Number.MAX_SAFE_INTEGER) }) as PassReport;
    expect(reportToFields(r).fields.nav_total_minor).toBe(BigInt(Number.MAX_SAFE_INTEGER));
  });

  it("accepts NAV 0 and expires_at = as_of + 1", () => {
    expect(parseReport({ ...fixtureReport(), nav: fixtureNav(0) }).overall).toBe("PASS");
    expect(parseReport({ ...fixtureReport(), expires_at: V.fields.as_of + 1 }).overall).toBe("PASS");
  });
});

describe("report validation: schema_version and core schema", () => {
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

  it.each<[string, unknown]>([
    ["overall", "OK"],
    ["checks_bitmap", -1],
    ["checks_bitmap", 1.5],
    ["evidence_root", "00".repeat(31)],
    ["evidence_root", "AB".repeat(32)],
    ["inputs_hash", "zz".repeat(32)],
    ["code_hash", "abc"],
    ["as_of", 1.5],
    ["as_of", -10],
    ["method_version", ""],
    ["method_version", "nav-v0.2"],
    ["nav", { ...fixtureNav(), total_minor: 1.5 }],
    ["nav", { ...fixtureNav(), total_minor: "1250000000" }],
    ["nav", { currency: "INR", total_minor: 1 }],
    ["unresolved", undefined],
    ["pack_id", undefined],
  ])("core refuses %s = %j", (k, v) => {
    expect(() => parseReport({ ...fixtureReport(), [k]: v })).toThrow(/invalid report/);
  });

  it("timestamps are integer unix seconds only (no ISO strings)", () => {
    expect(() => parseReport({ ...fixtureReport(), as_of: "2026-11-28T00:00:00Z" })).toThrow(/invalid report/);
    expect(() => parseReport({ ...fixtureReport(), expires_at: "2027-02-26T00:00:00Z" })).toThrow(/invalid report/);
  });

  it("core refuses a FAIL report missing core-required fields", () => {
    expect(() => parseReport({ schema_version: "inquest-report-v1", asset_id: "INQ-1", overall: "FAIL" })).toThrow(
      /invalid report/,
    );
  });
});

describe("report validation: publisher rules stricter than core", () => {
  it("refuses a lowercase asset_id", () => {
    const asset_id = "inq-in-2026-0001";
    const r = { ...fixtureReport(), asset_id, asset_hash: sha256Hex(asset_id) };
    expect(() => parseReport(r)).toThrow(/asset_id fails charset rule/);
  });

  it("refuses an asset_hash that is not the tagged hash (on-chain seed)", () => {
    expect(() => parseReport({ ...fixtureReport(), asset_hash: "00".repeat(32) })).toThrow(/asset_hash does not match/);
  });

  it("refuses a negative NAV (would wrap in u64)", () => {
    expect(() => parseReport({ ...fixtureReport(), nav: fixtureNav(-1) })).toThrow(/total_minor is negative/);
  });

  it.each([0, 5])("refuses tier %j", (tier) => {
    expect(() => parseReport({ ...fixtureReport(), tier })).toThrow(/tier must be 1\.\.4|invalid report/);
  });

  it.each([0, -60])("refuses expires_at = as_of + %j", (d) => {
    expect(() => parseReport({ ...fixtureReport(), expires_at: V.fields.as_of + d })).toThrow(/expires_at must be after as_of/);
  });

  it("refuses an abbreviated code_hash (core allows 7..40 hex)", () => {
    expect(() => parseReport({ ...fixtureReport(), code_hash: "5e2b9c0" })).toThrow(/40-hex git commit/);
  });

  it("refuses a non-uppercase currency (core only checks length 3)", () => {
    expect(() => parseReport({ ...fixtureReport(), nav: { ...fixtureNav(), currency: "inr" } })).toThrow(/ISO 4217/);
  });
});

describe("FAIL / REVIEW (revoke only)", () => {
  it.each(["FAIL", "REVIEW"] as const)("%s with only core-required fields is accepted", (overall) => {
    const r = fixtureVerdict(overall);
    delete r.extra;
    expect(parseReport(r).overall).toBe(overall);
  });

  it.each(["FAIL", "REVIEW"] as const)("%s with negative NAV or expires_at <= as_of still revokes", (overall) => {
    const r = { ...fixtureVerdict(overall), nav: fixtureNav(-5), expires_at: V.fields.as_of, code_hash: "5e2b9c0" };
    expect(parseReport(r).overall).toBe(overall);
  });

  it("FAIL still needs a valid asset_id", () => {
    const asset_id = "inq-lower";
    expect(() => parseReport({ ...fixtureVerdict("FAIL"), asset_id, asset_hash: sha256Hex(asset_id) })).toThrow(
      /asset_id fails charset rule/,
    );
  });
});

// The tagged asset hash straight from core (no asset_id validation, so tests can
// build reports for invalid ids and check that the publisher refuses them).
function sha256Hex(s: string): string {
  return coreAssetHash(s).toString("hex");
}

describe("revocation is never blocked by report drift (review fix)", () => {
  it.each(["FAIL", "REVIEW"] as const)("accepts a %s header with drifted or missing body fields", (overall) => {
    const drifted = {
      schema_version: "inquest-report-v1",
      pack_id: "pk_fixture",
      asset_id: V.derivation.asset_id,
      overall,
      method_version: "nav-v0.2", // core only allows nav-v0.1
      // no nav, no checks, no tier, no hashes, no asset_hash
    };
    const r = parseReport(drifted);
    expect(r.overall).toBe(overall);
    expect(r.asset_id).toBe(V.derivation.asset_id);
  });

  it("accepts a FAIL whose asset_hash uses a different formula", () => {
    expect(parseReport({ ...fixtureVerdict("FAIL"), asset_hash: "00".repeat(32) }).overall).toBe("FAIL");
  });

  it("still refuses a FAIL with an invalid asset_id or a missing pack_id", () => {
    expect(() => parseReport({ ...fixtureVerdict("FAIL"), asset_id: "inq-1" })).toThrow(/charset/);
    const noPack: Record<string, unknown> = { ...fixtureVerdict("FAIL") };
    delete noPack.pack_id;
    expect(() => parseReport(noPack)).toThrow(/invalid report header/);
  });

  it("still applies the full core schema to PASS", () => {
    expect(() => parseReport({ ...fixtureReport(), method_version: "nav-v0.2" })).toThrow(/invalid report/);
  });
});

describe("asset_hash is the on-chain seed (single implementation)", () => {
  it("fixture report asset_hash equals the attestation vector's seed", () => {
    expect(fixtureReport().asset_hash).toBe(V.derivation.asset_hash_hex);
    expect(toHex(assetHash(V.derivation.asset_id))).toBe(V.derivation.asset_hash_hex);
  });
  it("refuses a PASS report still using the old plain SHA-256(asset_id)", async () => {
    const { createHash } = await import("node:crypto");
    const plain = createHash("sha256").update(V.derivation.asset_id, "utf8").digest("hex");
    expect(() => parseReport({ ...fixtureReport(), asset_hash: plain })).toThrow(/inquest:asset:v1/);
  });
});
