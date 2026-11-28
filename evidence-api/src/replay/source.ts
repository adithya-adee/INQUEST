// Where replay reads "what was attested" from. Pluggable so tests (and auditors
// holding a report file) work without a chain, and the devnet reader reads Solana.

/** The attested fields replay compares, mirroring the SAS schema inquest-asset-v1 (plan §3.7). */
export interface Attestation {
  asset_id: string;
  overall: "PASS" | "FAIL" | "REVIEW";
  tier: number;
  /** u64 on-chain, so bigint here; local values are converted before comparing. */
  nav_total_minor: bigint;
  inputs_hash: string; // 32-byte lowercase hex
  evidence_root: string; // 32-byte lowercase hex
  code_hash: string; // git commit, 7-40 hex
  /** SAS expiry (i64 unix seconds), when the source has one (devnet). Reported, not compared. */
  expires_at?: bigint;
}

export interface AttestationSource {
  /** Human-readable origin, printed in the replay output (e.g. "local:report.json"). */
  readonly description: string;
  /** Fetch the attestation for this asset. Throw SourceError if it cannot be read. */
  fetch(assetId: string): Promise<Attestation>;
}

/** The attestation could not be obtained at all (missing file, RPC down, no attestation). Exit 2, not 1. */
export class SourceError extends Error {}
