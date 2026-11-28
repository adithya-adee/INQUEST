// Check C08: PDF digital signatures (plan v3.2 tier T1, "PDF signature valid (PAdES)").
//
// C02-C07 only test that documents agree with each other; a forger who edits every document
// consistently passes them. A valid signature from the issuer is the only defence against that.
// Signatures are verified at ingest (pdfsig.ts); this turns them into one CheckResult.
//
//   verified     every document type in SIGNED_DOCS is signed by a trusted signer, and every
//                signature present anywhere in the pack is valid
//   failed       any signature present is invalid, untrusted, expired at as_of, or the file was
//                modified after signing (forces overall FAIL: any failed check does, see overallOf in core)
//   not_checked  none of the SIGNED_DOCS documents carries a signature (or no policy for the
//                asset type)
//   manual_review  some but not all of them are signed, all validly
//
// C08 is not required and never counts towards the tier. A not_checked C08 is left out of the
// report (withC08): reports for unsigned packs stay byte-identical to the C01-C07 reports, and
// bit 7 of checks_bitmap is 0 either way.
import type { CheckResult, CheckStatus } from "@inquest/core";
import type { Pack, PackFile } from "./ingest.js";

/** Per asset type: the doc_types whose issuer must sign. */
export const SIGNED_DOCS: Readonly<Record<string, readonly string[]>> = {
  real_estate: ["title", "appraisal", "insurance"],
  collectible: ["grading_certificate", "vault_receipt", "vault_insurance"],
};

const N = "pdf_signatures";
const mk = (status: CheckStatus, detail: string): CheckResult =>
  ({ id: "C08", name: N, status, tier: 1, required: false, detail });

function outcome(f: PackFile): string {
  const sigs = f.signatures ?? [];
  if (f.actual_sha256 === null) return `${f.name}: missing`;
  if (!sigs.length) return `${f.name}: unsigned`;
  return sigs
    .map((s) => `${f.name}: ${s.valid ? "valid" : `invalid (${s.reason})`}, signer CN="${s.signer_cn ?? "unknown"}"`)
    .join("; ");
}

export function c08(p: Pack): CheckResult {
  const want = SIGNED_DOCS[p.manifest.asset_type];
  if (!want) return mk("not_checked", `No signature policy for asset type ${p.manifest.asset_type}`);
  const wanted = p.files.filter((f) => want.includes(f.doc_type));
  const shown = p.files.filter((f) => want.includes(f.doc_type) || f.signatures?.length);
  const detail = shown.map(outcome).join("; ");
  const bad = p.files.some((f) => f.signatures?.some((s) => !s.valid));
  if (bad) return mk("failed", detail);
  const signed = (f: PackFile) => (f.signatures?.length ?? 0) > 0;
  if (!wanted.some(signed)) return mk("not_checked", `No signatures on ${want.join(", ")}`);
  const complete = want.every((t) => wanted.some((f) => f.doc_type === t)) && wanted.every(signed);
  return mk(complete ? "verified" : "manual_review", detail);
}

/** Append C08 to the C01-C07 results unless it is not_checked. */
export function withC08(checks: CheckResult[], p: Pack): CheckResult[] {
  const r = c08(p);
  return r.status === "not_checked" ? checks : [...checks, r];
}
