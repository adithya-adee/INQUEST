// Collectible (graded trading card) checks in the same seven slots as real estate:
// same IDs, tiers, required flags and bitmap; names and evidence differ.
import type { CheckResult, CheckStatus, DocType } from "@inquest/core";
import { DOC_TYPES } from "@inquest/core";
import type { Pack } from "./ingest.js";
import { daysBefore, normaliseId, normaliseName, parseDate, parseMinor, toDateStr } from "./util.js";

type Id = CheckResult["id"];
const mk = (id: Id, name: string, tier: number, status: CheckStatus, detail: string): CheckResult =>
  ({ id, name, status, tier, required: true, detail });

const field = (p: Pack, t: DocType, k: string) => p.files.find((f) => f.doc_type === t)?.fields[k];
const money = (p: Pack, t: DocType, k: string) => parseMinor(field(p, t, k), p.manifest.currency);

/** A price appraisal older than this many days before as_of is stale. Card prices move faster than property. */
export const PRICE_FRESH_DAYS = 90;

export function c01(p: Pack): CheckResult {
  const N = "transit_integrity";
  const missing = DOC_TYPES.collectible.filter((t) => !p.files.some((f) => f.doc_type === t));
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
    ["purchase_invoice", field(p, "purchase_invoice", "Buyer")],
    ["vault_receipt", field(p, "vault_receipt", "Depositor")],
    ["vault_insurance", field(p, "vault_insurance", "Policyholder")],
  ];
  const missing = sources.filter(([, v]) => !normaliseName(v)).map(([s]) => s);
  if (missing.length) return mk("C02", N, 3, "manual_review", `Owner not found in: ${missing.join(", ")}`);
  const norm = sources.map(([s, v]) => [s, normaliseName(v)!] as const);
  if (norm.some(([, v]) => v !== norm[0][1])) return mk("C02", N, 3, "failed",
    `Owner mismatch: ${norm.map(([s, v]) => `${s}="${v}"`).join(", ")}`);
  return mk("C02", N, 3, "verified", "Owner matches on declared, purchase invoice, vault receipt, vault insurance");
}

export function c03(p: Pack): CheckResult {
  const N = "certificate_match";
  const SLAB_DOCS: DocType[] = ["grading_certificate", "vault_receipt", "purchase_invoice"];
  const rows = (k: string): [string, string | undefined][] => SLAB_DOCS.map((t) => [t, field(p, t, k)]);
  const certs = rows("Certificate No");
  const sets = rows("Set");
  const cards = rows("Card No");
  const ids: [string, string | undefined][] = [
    ["vault_receipt", field(p, "vault_receipt", "Asset ID")],
    ["share_register", field(p, "share_register", "Asset ID")],
  ];
  const missing = [...certs, ...sets, ...cards, ...ids].filter(([, v]) => !normaliseId(v)).map(([s]) => s);
  if (missing.length) return mk("C03", N, 3, "manual_review", `Identifier missing in: ${[...new Set(missing)].join(", ")}`);
  const fmt = (r: [string, string | undefined][]) => r.map(([s, v]) => `${s}="${v}"`).join(", ");
  const same = (r: [string, string | undefined][]) => r.every(([, v]) => normaliseId(v) === normaliseId(r[0][1]));
  if (!same(certs)) return mk("C03", N, 3, "failed", `Grading certificate number mismatch: ${fmt(certs)}`);
  if (!same(sets) || !same(cards)) return mk("C03", N, 3, "failed",
    `Card identity mismatch: set ${fmt(sets)}; card ${fmt(cards)}`);
  const want = normaliseId(p.manifest.asset_id);
  const iDiff = ids.filter(([, v]) => normaliseId(v) !== want);
  if (iDiff.length) return mk("C03", N, 3, "failed", `Asset ID mismatch vs ${p.manifest.asset_id}: ${fmt(iDiff)}`);
  return mk("C03", N, 3, "verified",
    `Certificate ${normaliseId(certs[0][1])} and card ${normaliseId(sets[0][1])} ${normaliseId(cards[0][1])} consistent across documents`);
}

export function c04(p: Pack): CheckResult {
  const N = "price_fresh";
  const d = parseDate(field(p, "price_appraisal", "Appraisal Date"));
  if (d === null) return mk("C04", N, 3, "manual_review", "Appraisal date missing or unreadable");
  const asOf = p.manifest.as_of, earliest = daysBefore(asOf, PRICE_FRESH_DAYS);
  if (d > asOf) return mk("C04", N, 3, "failed", `Appraisal dated ${toDateStr(d)}, after as_of ${toDateStr(asOf)}`);
  if (d < earliest) return mk("C04", N, 3, "failed",
    `Appraisal dated ${toDateStr(d)}, older than ${PRICE_FRESH_DAYS} days (earliest ${toDateStr(earliest)})`);
  return mk("C04", N, 3, "verified", `Appraisal dated ${toDateStr(d)}, within ${PRICE_FRESH_DAYS} days of as_of`);
}

export function c05(p: Pack): CheckResult {
  const N = "vault_insurance_valid";
  const from = parseDate(field(p, "vault_insurance", "Valid From"));
  const to = parseDate(field(p, "vault_insurance", "Valid To"));
  if (from === null || to === null) return mk("C05", N, 3, "manual_review", "Policy period missing or unreadable");
  const asOf = p.manifest.as_of;
  if (asOf < from || asOf > to) return mk("C05", N, 3, "failed",
    `Vault policy ${toDateStr(from)} to ${toDateStr(to)} does not cover as_of ${toDateStr(asOf)}`);
  return mk("C05", N, 3, "verified", `Vault policy ${toDateStr(from)} to ${toDateStr(to)} covers as_of`);
}

export function c06(p: Pack): CheckResult {
  const N = "lien_match";
  const stmt = money(p, "lien_statement", "Total Encumbrances");
  if (stmt === null) return mk("C06", N, 3, "manual_review", "Total encumbrances missing or unreadable");
  const decl = p.manifest.declared.liabilities_minor;
  // within 0.5% of declared: |stmt - decl| * 200 <= decl (integer maths); declared 0 needs exactly 0
  const ok = decl === 0 ? stmt === 0 : Math.abs(stmt - decl) * 200 <= decl;
  if (!ok) return mk("C06", N, 3, "failed",
    `Lien statement ${stmt} vs declared ${decl} minor units: undisclosed encumbrance`);
  return mk("C06", N, 3, "verified", `Lien statement ${stmt} within 0.5% of declared ${decl} minor units`);
}

export function c07(p: Pack): CheckResult {
  const N = "share_register_match";
  const value = money(p, "price_appraisal", "Appraised Value");
  const liab = money(p, "lien_statement", "Total Encumbrances");
  const raw = field(p, "share_register", "Total Shares");
  const shares = raw && /^\d+$/.test(raw) ? Number(raw) : null;
  const missing = [value === null && "appraised value", liab === null && "encumbrances", shares === null && "shares"].filter(Boolean);
  if (missing.length) return mk("C07", N, 3, "manual_review", `NAV inputs missing: ${missing.join(", ")}`);
  if (shares !== p.manifest.declared.units) return mk("C07", N, 3, "failed",
    `Share register ${shares} vs declared ${p.manifest.declared.units} shares`);
  return mk("C07", N, 3, "verified", `NAV inputs complete; ${shares} shares match register`);
}

export const runCollectibleChecks = (p: Pack): CheckResult[] => [c01(p), c02(p), c03(p), c04(p), c05(p), c06(p), c07(p)];

/** NAV inputs: appraised value, encumbrances, shares. */
export function collectibleNavInputs(p: Pack) {
  const raw = field(p, "share_register", "Total Shares");
  return {
    value: money(p, "price_appraisal", "Appraised Value"),
    liab: money(p, "lien_statement", "Total Encumbrances"),
    units: raw && /^\d+$/.test(raw) ? Number(raw) : null,
  };
}
