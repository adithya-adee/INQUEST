import "server-only";
import type { AttestationView, ChainMode, GateView, PublishView } from "@/lib/shared/chain-types";

export interface ChainAdapter {
  readonly mode: ChainMode;
  /** Pull the report for packId from the evidence API and reconcile the attestation with it. */
  publish(packId: string): Promise<PublishView>;
  getAttestation(assetId: string): Promise<AttestationView | null>;
  /** Call the gate's require_verified for the asset, as a buyer's transaction would. */
  checkGate(assetId: string): Promise<GateView>;
  /** Restore the listed state. */
  reset(): Promise<void>;
}
