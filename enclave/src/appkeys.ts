// Private app keys for the dstack simulator (`appkeys.json`, the dstack-types
// `AppKeys` struct with KeyProvider::None).
//
// The simulator derives every GetKey from `k256_key`:
//   seed = HKDF-SHA256(salt = "RATLS", ikm = k256_key, info = path, 32)   (dstack ra-tls kdf::derive_key)
// so the enclave's Solana signing key (path "inquest/publisher/v1") and its
// sealed-storage key ("inquest/storage/v1") are exactly as secret as this file.
// Upstream ships a PUBLIC appkeys.json in sdk/simulator/; with it anyone can
// re-derive both keys. A key that is registered on a public gate must come
// from a private file generated here and kept outside the repo.
//
// Nothing here prints or logs key bytes. The derived enclave PUBLIC key is
// computed so the generator can say which signer a file yields.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync, randomBytes, X509Certificate } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, statSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { getAddressDecoder } from "@solana/kit";
import { DERIVATION_PATH } from "./identity.js";
import { issueCert, toPem, type CertName } from "./dev-qe/x509.js";

/** dstack ra-tls kdf LEGACY_SALT. */
export const DSTACK_KDF_SALT = "RATLS";

/**
 * The enclave signer the PUBLIC upstream simulator keys yield (dstack rev b43a8a4b,
 * sdk/simulator/appkeys.json; also the pubkey in enclave/test/fixtures/sim-quote.json).
 * Anyone can derive its private key, so it must never be registered on devnet.
 */
export const PUBLIC_SIMULATOR_PUBKEY = "3uo1GCPb2HByVuVaW6jmx6z4cc6woKNG8MeNm3SK9g7B";

export const APPKEYS_CA_NAME: CertName = { cn: "INQUEST local enclave app CA", o: "INQUEST (development only)" };

export interface AppKeysFile {
  disk_crypt_key: string;
  env_crypt_key: string;
  k256_key: string;
  k256_signature: string;
  gateway_app_id: string;
  ca_cert: string;
  key_provider: { None: { key: string } };
}

const HEX32 = /^[0-9a-f]{64}$/;
const HEX65 = /^[0-9a-f]{130}$/;
// secp256k1 group order.
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

export class AppKeysError extends Error {}

/**
 * A fresh, private appkeys.json:
 *  - disk_crypt_key, env_crypt_key: 32 random bytes each
 *  - k256_key: a fresh secp256k1 private scalar (the app root every GetKey derives from)
 *  - k256_signature: 65 zero bytes. With KeyProvider::None there is no KMS, so there is
 *    no KMS signature; dstack only echoes it as the last link of GetKey's
 *    signature_chain, which INQUEST does not use.
 *  - ca_cert + key_provider.None.key: a fresh self-signed P-256 CA (the simulator's
 *    local TLS cert issuer).
 */
export function generateAppKeys(now: Date = new Date(), years = 10): AppKeysFile {
  const k256 = generateKeyPairSync("ec", { namedCurve: "secp256k1" }).privateKey;
  const d = k256.export({ format: "jwk" }).d;
  if (!d) throw new AppKeysError("secp256k1 key export failed");
  const caKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  const ca = issueCert({
    subject: APPKEYS_CA_NAME,
    subjectKey: caKey,
    issuer: APPKEYS_CA_NAME,
    issuerKey: caKey,
    ca: true,
    notBefore: new Date(now.getTime() - 60_000),
    notAfter: new Date(now.getTime() + years * 365 * 86_400_000),
  });
  return {
    disk_crypt_key: randomBytes(32).toString("hex"),
    env_crypt_key: randomBytes(32).toString("hex"),
    k256_key: Buffer.from(d, "base64url").toString("hex").padStart(64, "0"),
    k256_signature: "00".repeat(65),
    gateway_app_id: "any",
    ca_cert: toPem(ca),
    key_provider: { None: { key: caKey.export({ type: "pkcs8", format: "pem" }).toString() } },
  };
}

/** Structural check of an appkeys file (as dstack-types would parse it). Messages never quote key bytes. */
export function parseAppKeys(text: string): AppKeysFile {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    throw new AppKeysError("not JSON");
  }
  if (typeof j !== "object" || j === null) throw new AppKeysError("not a JSON object");
  const o = j as Record<string, unknown>;
  const str = (k: string): string => {
    const v = o[k];
    if (typeof v !== "string") throw new AppKeysError(`${k} must be a string`);
    return v;
  };
  for (const k of ["disk_crypt_key", "env_crypt_key", "k256_key"]) {
    if (!HEX32.test(str(k))) throw new AppKeysError(`${k} must be 32 bytes of lowercase hex`);
  }
  if (!HEX65.test(str("k256_signature"))) throw new AppKeysError("k256_signature must be 65 bytes of lowercase hex");
  const scalar = BigInt(`0x${str("k256_key")}`);
  if (scalar === 0n || scalar >= SECP256K1_N) throw new AppKeysError("k256_key is not a valid secp256k1 private key");
  str("gateway_app_id");
  let caCert: X509Certificate;
  try {
    caCert = new X509Certificate(str("ca_cert"));
  } catch {
    throw new AppKeysError("ca_cert is not a PEM certificate");
  }
  const kp = o.key_provider as { None?: { key?: unknown } } | undefined;
  if (!kp || typeof kp !== "object" || typeof kp.None?.key !== "string") {
    throw new AppKeysError("key_provider must be {\"None\": {\"key\": <PKCS#8 PEM>}} (the simulator's local key provider)");
  }
  let caKey;
  try {
    caKey = createPrivateKey(kp.None.key);
  } catch {
    throw new AppKeysError("key_provider.None.key is not a PEM private key");
  }
  if (!caCert.checkPrivateKey(caKey)) throw new AppKeysError("ca_cert does not match key_provider.None.key");
  return o as unknown as AppKeysFile;
}

/** The 32-byte seed dstack's GetKey(path) returns for these app keys. */
export function deriveSeed(keys: Pick<AppKeysFile, "k256_key">, path: string): Uint8Array {
  return new Uint8Array(hkdfSync("sha256", Buffer.from(keys.k256_key, "hex"), Buffer.from(DSTACK_KDF_SALT), Buffer.from(path, "utf8"), 32));
}

const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/** The enclave's Solana signer (base58) for these app keys: Ed25519 from GetKey("inquest/publisher/v1"). */
export function enclavePubkeyFor(keys: Pick<AppKeysFile, "k256_key">): string {
  const seed = deriveSeed(keys, DERIVATION_PATH);
  const priv = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
  const spki = createPublicKey(priv).export({ format: "der", type: "spki" });
  return getAddressDecoder().decode(new Uint8Array(spki.subarray(spki.length - 32)));
}

/** True when these are the public upstream simulator keys (same app root, or same derived signer). */
export function isPublicAppKeys(keys: Pick<AppKeysFile, "k256_key">, upstream?: Pick<AppKeysFile, "k256_key">): boolean {
  if (upstream && upstream.k256_key === keys.k256_key) return true;
  return enclavePubkeyFor(keys) === PUBLIC_SIMULATOR_PUBKEY;
}

/** SHA-256 of the file bytes: a non-secret identifier for "the same file". */
export function appKeysFingerprint(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Write a new appkeys file: refuses to overwrite, creates the parent (0700) if missing,
 * file mode 0600 from the first byte (O_CREAT|O_EXCL).
 */
export function writeNewAppKeys(path: string, keys: AppKeysFile = generateAppKeys()): { pubkey: string } {
  if (existsSync(path)) throw new AppKeysError(`${path} already exists; refusing to overwrite (it may be the only copy of a registered enclave key)`);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const text = `${JSON.stringify(keys, null, 2)}\n`;
  const fd = openSync(path, "wx", 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return { pubkey: enclavePubkeyFor(keys) };
}

export interface AppKeysCheck {
  pubkey: string;
  fingerprint: string;
  public: boolean;
  /** Group/other permission bits set on the file (should be none). */
  looseMode: boolean;
}

/** Validate an existing file; `upstreamPath` (optional) is the public upstream copy to compare against. */
export function checkAppKeysFile(path: string, upstreamPath?: string): AppKeysCheck {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    const code = (e as { code?: string }).code;
    throw new AppKeysError(`cannot read ${path}${code ? ` (${code})` : ""}`);
  }
  const keys = parseAppKeys(text);
  let upstream: AppKeysFile | undefined;
  if (upstreamPath && existsSync(upstreamPath)) upstream = parseAppKeys(readFileSync(upstreamPath, "utf8"));
  return {
    pubkey: enclavePubkeyFor(keys),
    fingerprint: appKeysFingerprint(text),
    public: isPublicAppKeys(keys, upstream),
    looseMode: (statSync(path).mode & 0o077) !== 0,
  };
}
