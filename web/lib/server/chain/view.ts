import "server-only";
import { decodeAttestationAccount, decodeAttestationData, toHex, type ChainAccount } from "@inquest/publisher";
import type { AttestationView, ChainMode } from "@/lib/shared/chain-types";

const OVERALL = { 1: "PASS", 2: "FAIL", 3: "REVIEW" } as const;

/** SAS attestation account bytes -> what the UI shows. The caller checks the owner. */
export function attestationView(mode: ChainMode, address: string, acc: ChainAccount): AttestationView {
  const h = decodeAttestationAccount(acc.data);
  const f = decodeAttestationData(h.data);
  return {
    mode,
    assetId: f.asset_id,
    address,
    overall: OVERALL[f.overall as 1 | 2 | 3] ?? "REVIEW",
    tier: f.tier,
    checksBitmap: f.checks_bitmap,
    navTotalMinor: f.nav_total_minor.toString(),
    navCurrency: f.nav_currency,
    asOf: Number(f.as_of),
    expiry: Number(h.expiry),
    evidenceRoot: toHex(f.evidence_root),
    inputsHash: toHex(f.inputs_hash),
    codeHash: f.code_hash,
  };
}
