// Storage: JSON files on disk, one folder per pack (plan §2).
//   <dataDir>/packs/<pack_id>/manifest.json
//   <dataDir>/packs/<pack_id>/secret.json      encrypted pack_secret
//   <dataDir>/packs/<pack_id>/files/<name>     uploaded bytes, names from the manifest
//   <dataDir>/packs/<pack_id>/report.json      written by /run
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Report, type Manifest } from "@inquest/core";
import { decryptSecret, encryptSecret, type EncryptedSecret } from "./secrets.js";

/** pack_id format. Route params are checked against this before touching the disk. */
export const PACK_ID_RE = /^pk_[0-9a-f]{32}$/;
export const newPackId = (): string => `pk_${randomBytes(16).toString("hex")}`;

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

/** Write to a temp name, then rename, so readers never see a half-written file. */
async function atomicWrite(path: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}

export class PackStore {
  constructor(private readonly dataDir: string) {}

  private dir(packId: string): string {
    if (!PACK_ID_RE.test(packId)) throw new Error(`invalid pack id ${packId}`);
    return join(this.dataDir, "packs", packId);
  }

  async create(packId: string, manifest: Manifest, secret: EncryptedSecret, files: Map<string, Uint8Array>): Promise<void> {
    const d = this.dir(packId);
    await mkdir(join(d, "files"), { recursive: true });
    for (const [name, bytes] of files) await writeFile(join(d, "files", name), bytes);
    await writeFile(join(d, "secret.json"), JSON.stringify(secret));
    // manifest last: its presence marks the pack as complete
    await atomicWrite(join(d, "manifest.json"), JSON.stringify(manifest, null, 2));
  }

  async manifest(packId: string): Promise<Manifest | null> {
    try {
      return JSON.parse(await readFile(join(this.dir(packId), "manifest.json"), "utf8"));
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  }

  async secret(packId: string): Promise<EncryptedSecret> {
    return JSON.parse(await readFile(join(this.dir(packId), "secret.json"), "utf8"));
  }

  /** null = not received (C01 reports it). Names come from the validated manifest. */
  async file(packId: string, name: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await readFile(join(this.dir(packId), "files", name)));
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  }

  async saveReport(packId: string, report: Report): Promise<void> {
    await atomicWrite(join(this.dir(packId), "report.json"), JSON.stringify(report, null, 2));
  }

  async report(packId: string): Promise<Report | null> {
    try {
      return Report.parse(JSON.parse(await readFile(join(this.dir(packId), "report.json"), "utf8")));
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  }
}

/**
 * Where the API keeps packs. pack_secret crosses this interface in plaintext;
 * each implementation protects it (and anything else) at rest. The default is
 * diskBackend; the enclave supplies a sealed one.
 */
export interface PackBackend {
  create(packId: string, manifest: Manifest, secret: Buffer, files: Map<string, Uint8Array>): Promise<void>;
  /** Raw stored manifest (validated again by the caller), or null for an unknown pack. */
  manifest(packId: string): Promise<unknown>;
  secret(packId: string): Promise<Buffer>;
  /** null = not received (C01 reports it). */
  file(packId: string, name: string): Promise<Uint8Array | null>;
  saveReport(packId: string, report: Report): Promise<void>;
  report(packId: string): Promise<Report | null>;
}

/** The evidence API's own storage: PackStore on disk, pack_secret encrypted under PACK_SECRET_KEY. */
export function diskBackend(dataDir: string, packSecretKey: string): PackBackend {
  const store = new PackStore(dataDir);
  return {
    create: (id, manifest, secret, files) => store.create(id, manifest, encryptSecret(packSecretKey, id, secret), files),
    manifest: (id) => store.manifest(id),
    secret: async (id) => decryptSecret(packSecretKey, id, await store.secret(id)),
    file: (id, name) => store.file(id, name),
    saveReport: (id, report) => store.saveReport(id, report),
    report: (id) => store.report(id),
  };
}
