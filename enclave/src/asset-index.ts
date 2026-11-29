// Asset index: the latest pack per asset and the last publish per asset, kept by the enclave so a
// stateless web tier (several short-lived instances, e.g. on Vercel) finds them on any instance.
// The web records a pack after running it (PUT /assets/{asset_id}/latest); the enclave records its
// own publishes (recordingPublish). Sealed at rest like the packs:
//
//   index key = HKDF-SHA256(root, salt = "inquest:index", info = "inquest:index:v1", 32)
//   file      = <dataDir>/index/assets.v1 = seal(index key, "index", "assets", JSON)
//
// No timestamps: entries are ordered by asset_id only.
import { hkdfSync, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isValidAssetId } from "@inquest/publisher";
import type { PublishFn } from "./publish.js";
import { SealedStoreError, seal, unseal } from "./sealed-store.js";

export type SourceKind = "sample" | "upload";

export interface PackSourceLabel {
  kind: SourceKind;
  /** Sample file name or the uploaded zip's (sanitised) name; shown in the Console. */
  name: string;
}

export interface LatestPack {
  pack_id: string;
  source: PackSourceLabel;
  overall: string;
}

export interface LastPublish {
  pack_id: string;
  action: string;
}

export interface AssetEntry {
  asset_id: string;
  latest?: LatestPack;
  published?: LastPublish;
}

/** The publish actions worth remembering (an "error" line changes nothing on chain). */
export const RECORDED_ACTIONS = new Set(["create", "refresh", "revoke", "noop", "unchanged"]);

/** Names as the web sends them: [A-Za-z0-9_ .-], 1-120 characters. */
export const SOURCE_NAME_RE = /^[\w.\- ]{1,120}$/;

export function isSourceLabel(v: unknown): v is PackSourceLabel {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return (
    Object.keys(o).length === 2 &&
    (o.kind === "sample" || o.kind === "upload") &&
    typeof o.name === "string" &&
    SOURCE_NAME_RE.test(o.name)
  );
}

export interface IndexPersistence {
  load(): Promise<Uint8Array | null>;
  save(bytes: Uint8Array): Promise<void>;
}

/** For tests, and for a service started without a data directory. */
export function memoryPersistence(): IndexPersistence & { bytes: Uint8Array | null } {
  const p = {
    bytes: null as Uint8Array | null,
    async load() {
      return p.bytes;
    },
    async save(b: Uint8Array) {
      p.bytes = b;
    },
  };
  return p;
}

export const INDEX_KEY_SALT = "inquest:index";
export const INDEX_KEY_INFO = "inquest:index:v1";

export function indexKey(root: Uint8Array): Buffer {
  if (root.length !== 32) throw new SealedStoreError(`storage root key must be 32 bytes, got ${root.length}`);
  return Buffer.from(hkdfSync("sha256", root, Buffer.from(INDEX_KEY_SALT, "utf8"), Buffer.from(INDEX_KEY_INFO, "utf8"), 32));
}

/** AES-256-GCM under the index key, written atomically next to the sealed packs. */
export function sealedPersistence(dataDir: string, root: Uint8Array): IndexPersistence {
  const key = indexKey(root);
  const dir = join(dataDir, "index");
  const file = join(dir, "assets.v1");
  return {
    async load() {
      let blob: Buffer;
      try {
        blob = await readFile(file);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw e;
      }
      return unseal(key, "index", "assets", blob);
    },
    async save(bytes) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
      await writeFile(tmp, seal(key, "index", "assets", bytes), { mode: 0o600 });
      await rename(tmp, file);
    },
  };
}

export class AssetIndex {
  readonly #entries: Map<string, AssetEntry>;
  #writes: Promise<void> = Promise.resolve();

  private constructor(
    private readonly persistence: IndexPersistence,
    entries: AssetEntry[],
  ) {
    this.#entries = new Map(entries.map((e) => [e.asset_id, e]));
  }

  static async open(persistence: IndexPersistence): Promise<AssetIndex> {
    const bytes = await persistence.load();
    if (bytes === null) return new AssetIndex(persistence, []);
    const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as { assets?: unknown };
    if (!Array.isArray(parsed.assets)) throw new SealedStoreError("asset index is malformed");
    return new AssetIndex(persistence, parsed.assets as AssetEntry[]);
  }

  get(assetId: string): AssetEntry | null {
    const e = this.#entries.get(assetId);
    return e ? structuredClone(e) : null;
  }

  list(): AssetEntry[] {
    return [...this.#entries.keys()].sort().map((id) => structuredClone(this.#entries.get(id)!));
  }

  setLatest(assetId: string, latest: LatestPack): Promise<AssetEntry> {
    return this.#update(assetId, (e) => ({ ...e, latest }));
  }

  recordPublish(assetId: string, published: LastPublish): Promise<AssetEntry> {
    return this.#update(assetId, (e) => ({ ...e, published }));
  }

  #update(assetId: string, f: (e: AssetEntry) => AssetEntry): Promise<AssetEntry> {
    if (!isValidAssetId(assetId)) return Promise.reject(new Error(`invalid asset_id ${assetId}`));
    const next = f(this.#entries.get(assetId) ?? { asset_id: assetId });
    this.#entries.set(assetId, next);
    // Serialise writes so the file always holds a complete, recent snapshot.
    const snapshot = Buffer.from(JSON.stringify({ assets: this.list() }), "utf8");
    const write = this.#writes.then(() => this.persistence.save(snapshot));
    this.#writes = write.catch(() => undefined);
    return write.then(() => structuredClone(next));
  }
}

/** Wrap the publisher so every publish that reached the chain is remembered per asset. */
export function recordingPublish(publish: PublishFn, index: AssetIndex, warn: (m: string) => void = console.error): PublishFn {
  return async (packId) => {
    const line = await publish(packId);
    if (line.asset_id && RECORDED_ACTIONS.has(line.action)) {
      await index.recordPublish(line.asset_id, { pack_id: packId, action: line.action }).catch((e: Error) => {
        warn(`inquest-enclave: could not record publish of ${packId}: ${e.message}`);
      });
    }
    return line;
  };
}
