import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import fc from "fast-check";
import {
  canonicalString, buildTree, proofFor, verifyProof, hex, inputsHash,
  overallOf, tierOf, checksBitmap, assetHash, ASSET_HASH_DOMAIN, sha256, type EvidenceRecord, type CheckResult,
  Manifest,
} from "../src/index.js";

const SECRET = Buffer.alloc(32, 7);
const recs = (n: number): EvidenceRecord[] =>
  Array.from({ length: n }, (_, i) => ({ record_id: `C:C0${i + 1}`, status: "verified" }));

describe("canonical JSON", () => {
  it("golden bytes, key order irrelevant", () => {
    const a = canonicalString({ b: 2, a: 1, n: "Shakti Holdings" });
    const b = canonicalString({ n: "Shakti Holdings", a: 1, b: 2 });
    expect(a).toBe('{"a":1,"b":2,"n":"Shakti Holdings"}');
    expect(a).toBe(b);
  });
  it("rejects floats and non-finite", () => {
    expect(() => canonicalString({ x: 1.5 })).toThrow();
    expect(() => canonicalString({ x: NaN })).toThrow();
    expect(() => canonicalString([Infinity])).toThrow();
  });
  it("non-ASCII stable", () => {
    expect(canonicalString({ o: "शक्ति" })).toBe('{"o":"शक्ति"}');
  });
});

describe("merkle", () => {
  for (const n of [1, 2, 3, 5, 8]) {
    it(`every proof verifies with ${n} leaves`, () => {
      const t = buildTree(recs(n), SECRET);
      for (const r of t.records) expect(verifyProof(proofFor(t, r.record_id), hex(t.root))).toBe(true);
    });
  }
  it("deterministic and order-independent", () => {
    const a = buildTree(recs(5), SECRET);
    const b = buildTree([...recs(5)].reverse(), SECRET);
    expect(hex(a.root)).toBe(hex(b.root));
  });
  it("different secret changes root", () => {
    expect(hex(buildTree(recs(3), SECRET).root)).not.toBe(hex(buildTree(recs(3), Buffer.alloc(32, 8)).root));
  });
  it("single leaf root = leaf (domain-separated from node)", () => {
    const t = buildTree(recs(1), SECRET);
    expect(t.levels.length).toBe(1);
  });
  it("rejects duplicate ids", () => {
    expect(() => buildTree([...recs(2), recs(1)[0]], SECRET)).toThrow();
  });
  it("property: any change to a record breaks its proof", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 8 }), fc.integer({ min: 0, max: 7 }), fc.string(), (n, k, s) => {
        const t = buildTree(recs(n), SECRET);
        const p = proofFor(t, t.records[k % n].record_id);
        const tampered = { ...p, record: { ...p.record, status: "x" + s } };
        return verifyProof(tampered, hex(t.root)) === false;
      }),
    );
  });
});

describe("binding + aggregation", () => {
  const m = Manifest.parse({
    asset_id: "INQ-IN-2026-0001", asset_type: "real_estate", currency: "INR",
    as_of: 1795824000, fx_rate_e8: 100000000,
    declared: { owner: "Shakti Holdings Pvt Ltd", liabilities_minor: 250000000, units: 1000 },
    files: [
      { name: "title.pdf", doc_type: "title", sha256: "a".repeat(64) },
      { name: "appraisal.pdf", doc_type: "appraisal", sha256: "b".repeat(64) },
    ],
  });
  it("inputs_hash: file order irrelevant, byte change matters", () => {
    const h1 = hex(inputsHash(m));
    expect(hex(inputsHash({ ...m, files: [...m.files].reverse() }))).toBe(h1);
    const changed = { ...m, files: [{ ...m.files[0], sha256: "c".repeat(64) }, m.files[1]] };
    expect(hex(inputsHash(changed))).not.toBe(h1);
  });
  const c = (id: string, status: CheckResult["status"], tier = 3, required = true): CheckResult =>
    ({ id: id as CheckResult["id"], name: id, status, tier, required, detail: "" });
  it("overall + tier + bitmap", () => {
    const all = ["C01", "C02", "C03"].map((i) => c(i, "verified"));
    expect(overallOf(all)).toBe("PASS");
    expect(overallOf([...all, c("C04", "failed")])).toBe("FAIL");
    expect(overallOf([...all, c("C04", "manual_review")])).toBe("REVIEW");
    expect(overallOf(all, ["N:appraised_value"])).toBe("REVIEW");
    expect(tierOf([c("C02", "verified", 2), c("C03", "verified", 3)])).toBe(3);
    expect(checksBitmap(all)).toBe(0b111);
  });
  it("C01 is excluded from tier but still decides PASS/FAIL", () => {
    expect(tierOf([c("C01", "verified", 4), c("C02", "verified", 3)])).toBe(3);
    expect(tierOf([c("C01", "verified", 4), c("C02", "verified", 2)])).toBe(2);
    expect(tierOf([c("C01", "verified", 4)])).toBe(4); // nothing left to rate
    expect(overallOf([c("C01", "failed", 4), c("C02", "verified", 3)])).toBe("FAIL");
    expect(overallOf([c("C01", "manual_review", 4), c("C02", "verified", 3)])).toBe("REVIEW");
  });
  it("non-required checks never affect tier", () => {
    expect(tierOf([c("C02", "verified", 2), c("C08", "not_checked", 4, false)])).toBe(2);
  });
  describe("overallOf: any failed check -> FAIL; optional checks can't block PASS by absence", () => {
    const all = ["C01", "C02", "C03"].map((i) => c(i, "verified"));
    it("a failed OPTIONAL check forces FAIL (any id, not only C08)", () => {
      expect(overallOf([...all, c("C08", "failed", 1, false)])).toBe("FAIL");
      expect(overallOf([...all, c("C07", "failed", 3, false)])).toBe("FAIL");
    });
    it("FAIL wins over unresolved inputs and over a pending required check", () => {
      expect(overallOf([...all, c("C08", "failed", 1, false)], ["N:x"])).toBe("FAIL");
      expect(overallOf([...all, c("C04", "manual_review"), c("C08", "failed", 1, false)])).toBe("FAIL");
    });
    it("an absent optional check never blocks PASS", () => {
      expect(overallOf(all)).toBe("PASS");
    });
    it.each(["verified", "not_checked", "manual_review", "source_unavailable"] as const)(
      "an optional check in status %s never blocks PASS",
      (s) => expect(overallOf([...all, c("C08", s, 1, false)])).toBe("PASS"),
    );
    it("required checks still decide PASS vs REVIEW", () => {
      expect(overallOf([...all, c("C04", "manual_review"), c("C08", "verified", 1, false)])).toBe("REVIEW");
      expect(overallOf([...all, c("C04", "source_unavailable")])).toBe("REVIEW");
      expect(overallOf([...all, c("C04", "failed")])).toBe("FAIL");
    });
    it("optional checks never change tier; bitmap still records them", () => {
      expect(tierOf([...all, c("C08", "verified", 1, false)])).toBe(3);
      expect(checksBitmap([...all, c("C08", "verified", 1, false)])).toBe(0b1000_0111);
    });
  });
  it("asset_hash is 32 bytes", () => {
    expect(assetHash("INQ-IN-2026-0001").length).toBe(32);
  });
  it("asset_hash is the domain-tagged on-chain seed (matches the gate's attestation vector)", () => {
    const vector = JSON.parse(readFileSync(new URL("../../../fixtures/vectors/attestation.json", import.meta.url), "utf8"));
    expect(ASSET_HASH_DOMAIN).toBe(vector.derivation.asset_hash_domain);
    expect(hex(assetHash(vector.derivation.asset_id))).toBe(vector.derivation.asset_hash_hex);
    expect(hex(assetHash("INQ-IN-2026-0001"))).not.toBe(hex(sha256(Buffer.from("INQ-IN-2026-0001", "utf8"))));
  });
});
