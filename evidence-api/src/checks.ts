// Checks C01-C07 (plan §3.4). Pure functions over an ingested pack.
// The functions below are the real-estate checks; runChecks dispatches on asset_type.
import type { CheckResult, CheckStatus } from "@inquest/core";
import { runCollectibleChecks } from "./collectible.js";
import type { Pack, PackFile } from "./ingest.js";
import { monthsBefore, normaliseId, normaliseName, parseDate, parseInrMinor, toDateStr } from "./util.js";

type Id = CheckResult["id"];
const mk = (id: Id, name: string, tier: number, status: CheckStatus, detail: string): CheckResult =>
  ({ id, name, status, tier, required: true, detail });

const doc = (p: Pack, t: PackFile["doc_type"]) => p.files.find((f) => f.doc_type === t);
const field = (p: Pack, t: PackFile["doc_type"], k: string) => doc(p, t)?.fields[k];

const REQUIRED_DOCS: PackFile["doc_type"][] = ["title", "appraisal", "insurance", "liabilities", "unit_register"];

export function c01(p: Pack): CheckResult {
  const N = "transit_integrity";
  const missing = REQUIRED_DOCS.filter((t) => !doc(p, t));
  if (missing.length) return mk("C01", N, 4, "failed", `Missing document types: ${missing.join(", ")}`);
  const absent = p.files.filter((f) => f.actual_sha256 === null).map((f) => f.name);
  if (absent.length) return mk("C01", N, 4, "failed", `Files not received: ${absent.join(", ")}`);
  const bad = p.files.filter((f) => f.actual_sha256 !== f.expected_sha256).map((f) => f.name);
  if (bad.length) return mk("C01", N, 4, "failed", `Hash mismatch vs manifest: ${bad.join(", ")}`);
  const seen = new Map<string, string>();
  for (const f of p.files) {
    const prev = seen.get(f.actual_sha256!);
    if (prev) return mk("C01", N, 4, "failed", `Duplicate file content: ${prev} and ${f.name}`);
    seen.set(f.actual_sha256!, f.name);
  }
  return mk("C01", N, 4, "verified", `All ${p.files.length} files match manifest hashes; no duplicates`);
}

export function c02(p: Pack): CheckResult {
  const N = "owner_match";
  const sources: [string, string | undefined][] = [
    ["declared", p.manifest.declared.owner],
    ["title", field(p, "title", "Owner")],
    ["appraisal", field(p, "appraisal", "Owner")],
    ["insurance", field(p, "insurance", "Policyholder")],
  ];
  const missing = sources.filter(([, v]) => !normaliseName(v)).map(([s]) => s);
  if (missing.length) return mk("C02", N, 3, "manual_review", `Owner not found in: ${missing.join(", ")}`);
  const norm = sources.map(([s, v]) => [s, normaliseName(v)!] as const);
  const diff = norm.filter(([, v]) => v !== norm[0][1]);
  if (diff.length) return mk("C02", N, 3, "failed",
    `Owner mismatch: ${norm.map(([s, v]) => `${s}="${v}"`).join(", ")}`);
  return mk("C02", N, 3, "verified", "Owner matches on declared, title, appraisal, insurance");
}

export function c03(p: Pack): CheckResult {
  const N = "asset_id_match";
  const surveys: [string, string | undefined][] = [
    ["title", field(p, "title", "Survey No")],
    ["appraisal", field(p, "appraisal", "Survey No")],
    ["insurance", field(p, "insurance", "Survey No")],
    ["liabilities", field(p, "liabilities", "Survey No")],
  ];
  const ids: [string, string | undefined][] = [
    ["title", field(p, "title", "Asset ID")],
    ["unit_register", field(p, "unit_register", "Asset ID")],
  ];
  const missing = [...surveys, ...ids].filter(([, v]) => !normaliseId(v)).map(([s]) => s);
  if (missing.length) return mk("C03", N, 3, "manual_review", `Identifier missing in: ${[...new Set(missing)].join(", ")}`);
  const s0 = normaliseId(surveys[0][1]);
  const sDiff = surveys.filter(([, v]) => normaliseId(v) !== s0);
  if (sDiff.length) return mk("C03", N, 3, "failed",
    `Survey number mismatch: ${surveys.map(([s, v]) => `${s}="${v}"`).join(", ")}`);
  const want = normaliseId(p.manifest.asset_id);
  const iDiff = ids.filter(([, v]) => normaliseId(v) !== want);
  if (iDiff.length) return mk("C03", N, 3, "failed",
    `Asset ID mismatch vs ${p.manifest.asset_id}: ${iDiff.map(([s, v]) => `${s}="${v}"`).join(", ")}`);
  return mk("C03", N, 3, "verified", `Survey ${s0} and asset ID consistent across documents`);
}

export function c04(p: Pack): CheckResult {
  const N = "appraisal_fresh";
  const d = parseDate(field(p, "appraisal", "Valuation Date"));
  if (d === null) return mk("C04", N, 3, "manual_review", "Valuation date missing or unreadable");
  const asOf = p.manifest.as_of, earliest = monthsBefore(asOf, 12);
  if (d > asOf) return mk("C04", N, 3, "failed", `Valuation dated ${toDateStr(d)}, after as_of ${toDateStr(asOf)}`);
  if (d < earliest) return mk("C04", N, 3, "failed",
    `Valuation dated ${toDateStr(d)}, older than 12 months (earliest ${toDateStr(earliest)})`);
  return mk("C04", N, 3, "verified", `Valuation dated ${toDateStr(d)}, within 12 months of as_of`);
}

export function c05(p: Pack): CheckResult {
  const N = "insurance_valid";
  const from = parseDate(field(p, "insurance", "Valid From"));
  const to = parseDate(field(p, "insurance", "Valid To"));
  if (from === null || to === null) return mk("C05", N, 3, "manual_review", "Policy period missing or unreadable");
  const asOf = p.manifest.as_of;
  if (asOf < from || asOf > to) return mk("C05", N, 3, "failed",
    `Policy ${toDateStr(from)} to ${toDateStr(to)} does not cover as_of ${toDateStr(asOf)}`);
  return mk("C05", N, 3, "verified", `Policy ${toDateStr(from)} to ${toDateStr(to)} covers as_of`);
}

export function c06(p: Pack): CheckResult {
  const N = "liabilities_match";
  const stmt = parseInrMinor(field(p, "liabilities", "Total Outstanding"));
  if (stmt === null) return mk("C06", N, 3, "manual_review", "Total outstanding missing or unreadable");
  const decl = p.manifest.declared.liabilities_minor;
  // within 0.5% of declared: |stmt - decl| * 200 <= decl (integer maths)
  const ok = decl === 0 ? stmt === 0 : Math.abs(stmt - decl) * 200 <= decl;
  if (!ok) return mk("C06", N, 3, "failed", `Statement ${stmt} vs declared ${decl} paise exceeds 0.5% tolerance`);
  return mk("C06", N, 3, "verified", `Statement ${stmt} within 0.5% of declared ${decl} paise`);
}

export function c07(p: Pack): CheckResult {
  const N = "nav_inputs";
  const value = parseInrMinor(field(p, "appraisal", "Appraised Value"));
  const liab = parseInrMinor(field(p, "liabilities", "Total Outstanding"));
  const unitsRaw = field(p, "unit_register", "Total Units");
  const units = unitsRaw && /^\d+$/.test(unitsRaw) ? Number(unitsRaw) : null;
  const missing = [value === null && "appraised value", liab === null && "liabilities", units === null && "units"].filter(Boolean);
  if (missing.length) return mk("C07", N, 3, "manual_review", `NAV inputs missing: ${missing.join(", ")}`);
  if (units !== p.manifest.declared.units) return mk("C07", N, 3, "failed",
    `Unit register ${units} vs declared ${p.manifest.declared.units}`);
  return mk("C07", N, 3, "verified", `NAV inputs complete; ${units} units match register`);
}

export const runRealEstateChecks = (p: Pack): CheckResult[] => [c01(p), c02(p), c03(p), c04(p), c05(p), c06(p), c07(p)];

/** Same seven slots (IDs, tiers, required flags) for every asset type. */
export function runChecks(p: Pack): CheckResult[] {
  switch (p.manifest.asset_type) {
    case "real_estate": return runRealEstateChecks(p);
    case "collectible": return runCollectibleChecks(p);
  }
}
