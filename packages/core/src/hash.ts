import { createHash, createHmac } from "node:crypto";

export const sha256 = (...parts: (Buffer | Uint8Array)[]): Buffer => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
};

export const hmacSha256 = (key: Buffer | Uint8Array, msg: Buffer | Uint8Array): Buffer =>
  createHmac("sha256", key).update(msg).digest();

/** Domain tag for asset_hash (on-chain contract v1, docs/contract/onchain-v1.md §3). */
export const ASSET_HASH_DOMAIN = "inquest:asset:v1";

/**
 * asset_hash = SHA-256("inquest:asset:v1" || utf8(asset_id)): the 32-byte seed of the
 * gate's asset PDA ["asset", asset_hash], i.e. the SAS attestation nonce. This is the
 * single implementation: the report field and the publisher's address derivation both
 * use it, and the gate's Rust copy is pinned to it by fixtures/vectors/attestation.json.
 */
export const assetHash = (assetId: string): Buffer =>
  sha256(Buffer.from(ASSET_HASH_DOMAIN, "utf8"), Buffer.from(assetId, "utf8"));

/** Per-record salt = HMAC-SHA256(pack_secret, record_id) (gap 1, 19). */
export const recordSalt = (packSecret: Buffer, recordId: string): Buffer =>
  hmacSha256(packSecret, Buffer.from(recordId, "utf8"));

export const hex = (b: Buffer | Uint8Array): string => Buffer.from(b).toString("hex");
