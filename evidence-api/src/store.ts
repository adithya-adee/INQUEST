// Storage: JSON files on disk, one folder per pack (plan §2).
//   <dataDir>/packs/<pack_id>/manifest.json
//   <dataDir>/packs/<pack_id>/secret.json      encrypted pack_secret
//   <dataDir>/packs/<pack_id>/files/<name>     uploaded bytes, names from the manifest
//   <dataDir>/packs/<pack_id>/report.json      written by /run
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Report, type Manifest } from "@inquest/core";
import type { EncryptedSecret } from "./secrets.js";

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
