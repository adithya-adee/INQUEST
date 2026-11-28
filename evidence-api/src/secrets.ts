// Per-pack secrets (plan §3.5, gap 19): 32 random bytes made at upload, returned
// once to the sponsor, stored encrypted at rest with AES-256-GCM under PACK_SECRET_KEY.
// The pack_id is bound as associated data, so a secret file can't be swapped between packs.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { sha256 } from "@inquest/core";

export interface EncryptedSecret {
  alg: "aes-256-gcm";
  iv: string; // hex, 12 bytes
  tag: string; // hex, 16 bytes
  ct: string; // hex
}

export const newPackSecret = (): Buffer => randomBytes(32);

const keyFrom = (packSecretKey: string): Buffer => sha256(Buffer.from(packSecretKey, "utf8"));

export function encryptSecret(packSecretKey: string, packId: string, secret: Buffer): EncryptedSecret {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyFrom(packSecretKey), iv);
  c.setAAD(Buffer.from(packId, "utf8"));
  const ct = Buffer.concat([c.update(secret), c.final()]);
  return { alg: "aes-256-gcm", iv: iv.toString("hex"), tag: c.getAuthTag().toString("hex"), ct: ct.toString("hex") };
}

/** Throws if the key is wrong, the file was tampered with, or it belongs to another pack. */
export function decryptSecret(packSecretKey: string, packId: string, e: EncryptedSecret): Buffer {
  const d = createDecipheriv("aes-256-gcm", keyFrom(packSecretKey), Buffer.from(e.iv, "hex"));
  d.setAAD(Buffer.from(packId, "utf8"));
  d.setAuthTag(Buffer.from(e.tag, "hex"));
  return Buffer.concat([d.update(Buffer.from(e.ct, "hex")), d.final()]);
}
