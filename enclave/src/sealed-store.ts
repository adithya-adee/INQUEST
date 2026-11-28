// Sealed pack storage: the evidence API's PackBackend, but everything at rest
// is AES-256-GCM ciphertext under a key that only exists inside the TEE.
//
//   root     = dstack GetKey("inquest/storage/v1")             32 B, never logged or written
//   pack key = HKDF-SHA256(root, salt = utf8(pack_id), info = "inquest:pack:v1", 32)
//   object   = nonce(12, random) || AES-256-GCM(pack key, plaintext, AAD = utf8(pack_id "/" name)) || tag(16)
//
// Layout: <dataDir>/packs/<pack_id>/<hex(HMAC-SHA256(pack key, name))[0..32]>
// Object names (and so document file names) never appear on disk. Writes are
// atomic (temp + rename); the manifest is written last and marks a complete pack.
// Reads decrypt in memory only.
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Report, type Manifest } from "@inquest/core";
import type { PackBackend } from "@inquest/evidence-api";
import type { DstackLike } from "./identity.js";

export const STORAGE_KEY_PATH = "inquest/storage/v1";
export const STORAGE_KEY_PURPOSE = "storage";
export const STORAGE_KEY_ALGORITHM = "ed25519"; // 32 uniform bytes; used only as HKDF input
export const PACK_KEY_INFO = "inquest:pack:v1";
const NONCE = 12;
const TAG = 16;

/** Internal pack ids: the API's pk_<32 hex>, plus short test/fixture ids such as pk_fixture. */
const STORE_ID_RE = /^pk_[A-Za-z0-9_]{1,64}$/;

export class SealedStoreError extends Error {
  override name = "SealedStoreError";
}

/** The 32-byte storage root, derived by dstack inside the TEE. Never log or persist it. */
export async function deriveStorageRoot(dstack: DstackLike): Promise<Uint8Array> {
  const { key } = await dstack.getKey(STORAGE_KEY_PATH, STORAGE_KEY_PURPOSE, STORAGE_KEY_ALGORITHM);
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new SealedStoreError(`dstack storage key must be 32 bytes, got ${key instanceof Uint8Array ? key.length : typeof key}`);
  }
  return key;
}

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

export function packKey(root: Uint8Array, packId: string): Buffer {
  if (root.length !== 32) throw new SealedStoreError(`storage root key must be 32 bytes, got ${root.length}`);
  return Buffer.from(hkdfSync("sha256", root, Buffer.from(packId, "utf8"), Buffer.from(PACK_KEY_INFO, "utf8"), 32));
}

const aad = (packId: string, name: string) => Buffer.from(`${packId}/${name}`, "utf8");

export function seal(key: Buffer, packId: string, name: string, plaintext: Uint8Array): Buffer {
  const nonce = randomBytes(NONCE);
  const c = createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(aad(packId, name));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([nonce, ct, c.getAuthTag()]);
}

/** Throws SealedStoreError on a wrong key, wrong pack/object binding, truncation or any tampering. */
export function unseal(key: Buffer, packId: string, name: string, blob: Uint8Array): Buffer {
  if (blob.length < NONCE + TAG) throw new SealedStoreError(`sealed object ${packId}/${name} is truncated`);
  const b = Buffer.from(blob);
  try {
    const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, NONCE));
    d.setAAD(aad(packId, name));
    d.setAuthTag(b.subarray(b.length - TAG));
    return Buffer.concat([d.update(b.subarray(NONCE, b.length - TAG)), d.final()]);
  } catch {
    throw new SealedStoreError(`sealed object ${packId}/${name} failed authentication (wrong key, wrong pack, or tampered)`);
  }
}

async function atomicWrite(path: string, data: Uint8Array): Promise<void> {
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, data, { mode: 0o600 });
  await rename(tmp, path);
}

export class SealedPackStore implements PackBackend {
  readonly #root: Buffer;
  readonly #keys = new Map<string, Buffer>();

  constructor(
    readonly dataDir: string,
    rootKey: Uint8Array,
  ) {
    if (rootKey.length !== 32) throw new SealedStoreError(`storage root key must be 32 bytes, got ${rootKey.length}`);
    this.#root = Buffer.from(rootKey);
  }

  #key(packId: string): Buffer {
    if (!STORE_ID_RE.test(packId)) throw new SealedStoreError(`invalid pack id ${packId}`);
    let k = this.#keys.get(packId);
    if (!k) {
      k = packKey(this.#root, packId);
      this.#keys.set(packId, k);
    }
    return k;
  }

  #dir(packId: string): string {
    this.#key(packId);
    return join(this.dataDir, "packs", packId);
  }

  /** On-disk file name for an object: keyed hash, so names don't leak. */
  objectFile(packId: string, name: string): string {
    return join(this.#dir(packId), createHmac("sha256", this.#key(packId)).update(name, "utf8").digest("hex").slice(0, 32));
  }

  async #put(packId: string, name: string, plaintext: Uint8Array): Promise<void> {
    await atomicWrite(this.objectFile(packId, name), seal(this.#key(packId), packId, name, plaintext));
  }

  async #get(packId: string, name: string): Promise<Buffer | null> {
    let blob: Buffer;
    try {
      blob = await readFile(this.objectFile(packId, name));
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
    return unseal(this.#key(packId), packId, name, blob);
  }

  async create(packId: string, manifest: Manifest, secret: Buffer, files: Map<string, Uint8Array>): Promise<void> {
    await mkdir(this.#dir(packId), { recursive: true, mode: 0o700 });
    for (const [name, bytes] of files) await this.#put(packId, `file/${name}`, bytes);
    await this.#put(packId, "secret", secret);
    // manifest last: its presence marks the pack as complete
    await this.#put(packId, "manifest", Buffer.from(JSON.stringify(manifest), "utf8"));
  }

  async manifest(packId: string): Promise<unknown> {
    const b = await this.#get(packId, "manifest");
    return b === null ? null : (JSON.parse(b.toString("utf8")) as unknown);
  }

  async secret(packId: string): Promise<Buffer> {
    const b = await this.#get(packId, "secret");
    if (b === null) throw new SealedStoreError(`pack ${packId} has no sealed secret`);
    return b;
  }

  async file(packId: string, name: string): Promise<Uint8Array | null> {
    const b = await this.#get(packId, `file/${name}`);
    return b === null ? null : new Uint8Array(b);
  }

  async saveReport(packId: string, report: Report): Promise<void> {
    await this.#put(packId, "report", Buffer.from(JSON.stringify(report), "utf8"));
  }

  async report(packId: string): Promise<Report | null> {
    const b = await this.#get(packId, "report");
    return b === null ? null : Report.parse(JSON.parse(b.toString("utf8")));
  }
}
