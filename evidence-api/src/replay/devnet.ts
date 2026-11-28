// ============================================================================
// STUB: devnet adapter. NOT IMPLEMENTED. Do not fill in until the attestation
// encoding is agreed with Engineer B (Adii).
// ============================================================================
//
// It will:
//   1. derive the attestation address from the asset ID alone: asset_hash =
//      SHA-256(asset_id), gate PDA ["asset", asset_hash] as the SAS nonce, plus
//      credential + schema (plan §3.7);
//   2. read the account over JSON-RPC (RPC_URL, falling back to RPC_URL_FALLBACK),
//      check it's owned by the SAS program, and that it hasn't expired;
//   3. decode the inquest-asset-v1 fields with the shared attestation encoder
//      (byte layout and length prefixes not yet confirmed; see plan §3.7 and the
//      attestation-bytes vector in §6.2) into an Attestation.
//
// Blocked on: the encoder/decoder and its byte vector (ownership being settled
// between Engineer A and B), and the SAS credential/schema addresses from setup.
import { SourceError, type Attestation, type AttestationSource } from "./source.js";

export class DevnetSource implements AttestationSource {
  readonly description = "devnet";

  async fetch(_assetId: string): Promise<Attestation> {
    throw new SourceError(
      "the devnet attestation source is not implemented yet (it needs the attestation encoding). " +
        "Use --source local --report <report.json> for now.",
    );
  }
}
