// Plain-language names for the seven check slots, keyed by the report's check `name`.
// The report's own `detail` stays available one click away.
import type { CheckStatus } from "@inquest/core";

export interface CheckCopy {
  /** Row label, sentence case. */
  label: string;
  /** One sentence for a failed check, from the buyer's point of view. */
  failed: string;
}

const COPY: Record<string, CheckCopy> = {
  // collectibles
  transit_integrity: { label: "Files arrived intact", failed: "A file doesn't match the fingerprint in the manifest." },
  owner_match: { label: "Owner matches", failed: "The documents name different owners." },
  certificate_match: { label: "Certificate matches", failed: "Certificate doesn't match the vault receipt." },
  price_fresh: { label: "Price is recent", failed: "The price appraisal is more than 90 days old." },
  vault_insurance_valid: { label: "Vault insurance in force", failed: "The vault insurance has lapsed." },
  lien_match: { label: "No hidden liens", failed: "A lien exists that the seller didn't declare." },
  share_register_match: { label: "Shares match the register", failed: "The share register shows a different share count." },
  // real estate
  asset_id_match: { label: "Survey number matches", failed: "The documents describe different plots." },
  appraisal_fresh: { label: "Valuation is recent", failed: "The valuation is more than 12 months old." },
  insurance_valid: { label: "Insurance in force", failed: "The property insurance has lapsed." },
  liabilities_match: { label: "Liabilities match", failed: "Liabilities differ from what the seller declared." },
  nav_inputs: { label: "Units match the register", failed: "The unit register shows a different unit count." },
};

/**
 * Optional checks, keyed by ID: they appear in a report only when they ran. C08 (PDF signatures) is
 * left out of reports for unsigned packs, so the list shows it only when it is there.
 */
const BY_ID: Record<string, CheckCopy> = {
  C08: {
    label: "Issuer signatures",
    failed: "An issuer's signature is invalid, untrusted, or the document changed after signing.",
  },
};

export function checkCopy(name: string, id: string): CheckCopy {
  return COPY[name] ?? BY_ID[id] ?? { label: id, failed: `${id} failed.` };
}

/**
 * How a check row reads, one per report status. Only `failed` reads as a failure; `review`,
 * `not_checked` and `unavailable` are neutral: the check neither passed nor failed.
 */
export type RowState = "passed" | "review" | "not_checked" | "unavailable" | "failed";

export const ROW_WORD: Record<RowState, string> = {
  passed: "Passed",
  review: "Needs review",
  not_checked: "Not checked",
  unavailable: "Source unavailable",
  failed: "Failed",
};

const BY_STATUS: Record<CheckStatus, RowState> = {
  verified: "passed",
  manual_review: "review",
  not_checked: "not_checked",
  source_unavailable: "unavailable",
  failed: "failed",
};

export function rowState(status: CheckStatus): RowState {
  return BY_STATUS[status];
}

export const isNeutral = (state: RowState): boolean => state !== "passed" && state !== "failed";

export interface CertMismatch {
  certificate: string;
  vaultReceipt: string;
}

/** From C03's detail: grading_certificate="VLG-48213970", vault_receipt="VLG-48213907". */
export function certMismatch(detail: string): CertMismatch | null {
  const cert = /grading_certificate="([^"]+)"/.exec(detail)?.[1];
  const vault = /vault_receipt="([^"]+)"/.exec(detail)?.[1];
  return cert && vault && cert !== vault ? { certificate: cert, vaultReceipt: vault } : null;
}
