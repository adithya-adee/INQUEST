// What the UI receives from the chain adapter. Every result carries `mode` so the UI can
// label simulated steps where they happen.
export type ChainMode = "simulated" | "chain";
/** Where attestations live: the in-memory chain, a local validator (pnpm local:up), or devnet. */
export type Network = "simulated" | "localnet" | "devnet";
export type PublishAction = "create" | "refresh" | "revoke" | "noop" | "unchanged";

export interface PublishView {
  mode: ChainMode;
  assetId: string;
  action: PublishAction;
  attestation: string;
  /** Transaction signatures. Empty in simulated mode: nothing was sent. */
  signatures: string[];
}

export interface AttestationView {
  mode: ChainMode;
  assetId: string;
  address: string;
  overall: "PASS" | "FAIL" | "REVIEW";
  tier: number;
  checksBitmap: number;
  navTotalMinor: string;
  navCurrency: string;
  asOf: number;
  expiry: number;
  evidenceRoot: string;
  inputsHash: string;
  codeHash: string;
}

export type GateView =
  | { mode: ChainMode; ok: true; assetId: string; program: string; signature: string | null }
  | {
      mode: ChainMode;
      ok: false;
      assetId: string;
      program: string;
      error: string;
      code: number;
      signature: string | null;
    };

/** One row of the Console's "Assets on Solana". */
export interface AssetRow {
  assetId: string;
  /** Catalogue name, or null for an asset the demo doesn't list. */
  name: string | null;
  stamp:
    | { kind: "verified" | "other"; tier: number; expiry: number; address: string }
    | { kind: "revoked" }
    | { kind: "none" };
  latest: { source: string; overall: "PASS" | "FAIL" | "REVIEW" } | null;
}
