import { createHash, createHmac } from "node:crypto";

export const sha256 = (...parts: (Buffer | Uint8Array)[]): Buffer => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
};

export const hmacSha256 = (key: Buffer | Uint8Array, msg: Buffer | Uint8Array): Buffer =>
  createHmac("sha256", key).update(msg).digest();

/** asset_hash = SHA-256(utf8(asset_id)), used as the PDA seed (gap 9). */
export const assetHash = (assetId: string): Buffer => sha256(Buffer.from(assetId, "utf8"));

/** Per-record salt = HMAC-SHA256(pack_secret, record_id) (gap 1, 19). */
export const recordSalt = (packSecret: Buffer, recordId: string): Buffer =>
  hmacSha256(packSecret, Buffer.from(recordId, "utf8"));

export const hex = (b: Buffer | Uint8Array): string => Buffer.from(b).toString("hex");
