// What a reader of the chain concludes about an asset's stamp (the marketplace badge, the Console's
// asset table). Read-only and in require_verified's order: the attestation must exist at the derived
// PDA and be SAS-owned (the chain adapter returns null otherwise), must not be expired, and must pass.
import type { AttestationView } from "./chain-types";

export type StampState = "verified" | "expired" | "not_passing" | "revoked" | "none";

export function stampState(att: AttestationView | null, revokedThisSession: boolean, now: number): StampState {
  if (!att) return revokedThisSession ? "revoked" : "none";
  if (att.expiry <= now) return "expired";
  if (att.overall !== "PASS") return "not_passing";
  return "verified";
}

/** The attestation a buyer could rely on right now: only a live, passing one. */
export const liveStamp = (att: AttestationView | null, now: number): AttestationView | null =>
  stampState(att, false, now) === "verified" ? att : null;

export const nowSecs = () => Math.floor(Date.now() / 1000);
