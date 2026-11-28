import "server-only";
import type { AttestationView, ChainMode, GateView, Network, PublishView } from "@/lib/shared/chain-types";

export interface ChainAdapter {
  readonly mode: ChainMode;
  /** simulated, or the real cluster RPC_URL points at (localnet / devnet). */
  readonly network: Network;
  /** Pull the report for packId from the evidence API and reconcile the attestation with it. */
  publish(packId: string): Promise<PublishView>;
  getAttestation(assetId: string): Promise<AttestationView | null>;
  /** Call the gate's require_verified for the asset, as a buyer's transaction would. */
  checkGate(assetId: string): Promise<GateView>;
  /** Restore the listed state. */
  reset(): Promise<void>;
}
