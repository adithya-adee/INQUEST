// The demo's state: the latest pack inspected for each asset (with its files and pack_secret, for
// Replay) and the last publish per asset (to tell "revoked" from "never published").
//
// Two stores behind one interface (STATE_STORE, see config.ts):
//   memory   per server process, as before. Simulated mode, and chain mode against a plain
//            evidence API. Lost on restart, and not shared between instances.
//   backend  on the enclave (EVIDENCE_API_URL = ENCLAVE_URL): PUT/GET /assets/{id}/latest records
//            the latest pack, the enclave records its own publishes, GET /packs/{id}/report and
//            /bundle give back the report, files and pack_secret. Nothing lives in this process, so
//            any instance (e.g. on Vercel) can serve Inspect, then Publish, Audit and Replay.
// pack_secret stays on the server either way; it is never sent to the browser.
import "server-only";
import type { Overall, Report } from "@inquest/core";
import type { PublishAction } from "@/lib/shared/chain-types";
import type { WebConfig } from "./config";
import { EvidenceApiError, apiCall } from "./evidence";

export type PackSource = { kind: "sample"; file: string } | { kind: "upload"; name: string };

export interface CurrentPack {
  packId: string;
  source: PackSource;
  /** manifest.json and the PDFs as uploaded. */
  files: Map<string, Uint8Array>;
  packSecret: string;
  report: Report;
}

export interface LastPublish {
  packId: string;
  action: PublishAction;
}

/** What the Console and the Auditor list per asset, without the files. */
export interface AssetState {
  latest: { packId: string; source: PackSource; overall: Overall } | null;
  published: LastPublish | null;
}

export interface DemoStore {
  readonly kind: "memory" | "backend";
  /** After POST /packs and /run: this is now the asset's latest pack. */
  recordInspected(assetId: string, pack: CurrentPack): Promise<void>;
  /** Every asset with a pack or a publish recorded. */
  list(): Promise<Map<string, AssetState>>;
  get(assetId: string): Promise<AssetState | null>;
  /** The latest pack in full (report, files, pack_secret), or null. */
  current(assetId: string): Promise<CurrentPack | null>;
  recordPublish(assetId: string, p: LastPublish): Promise<void>;
  /** Reset demo in simulated mode. */
  clear(): Promise<void>;
}

export const sourceLabel = (s: PackSource) => (s.kind === "sample" ? s.file : s.name);

// --- memory ------------------------------------------------------------------------------

export class MemoryStore implements DemoStore {
  readonly kind = "memory" as const;
  readonly packs = new Map<string, CurrentPack>();
  readonly publishes = new Map<string, LastPublish>();

  async recordInspected(assetId: string, pack: CurrentPack) {
    this.packs.set(assetId, pack);
  }
  async list() {
    const ids = new Set([...this.packs.keys(), ...this.publishes.keys()]);
    return new Map([...ids].map((id) => [id, this.state(id)!] as const));
  }
  async get(assetId: string) {
    return this.state(assetId);
  }
  async current(assetId: string) {
    return this.packs.get(assetId) ?? null;
  }
  async recordPublish(assetId: string, p: LastPublish) {
    this.publishes.set(assetId, p);
  }
  async clear() {
    this.packs.clear();
    this.publishes.clear();
  }
  private state(assetId: string): AssetState | null {
    const p = this.packs.get(assetId);
    const pub = this.publishes.get(assetId);
    if (!p && !pub) return null;
    return { latest: p ? { packId: p.packId, source: p.source, overall: p.report.overall as Overall } : null, published: pub ?? null };
  }
}

// --- backend (the enclave) ---------------------------------------------------------------

/** The enclave's AssetEntry (enclave/src/asset-index.ts). */
interface Entry {
  asset_id: string;
  latest?: { pack_id: string; source: { kind: "sample" | "upload"; name: string }; overall: string };
  published?: { pack_id: string; action: string };
}

interface Bundle {
  pack_id: string;
  pack_secret: string;
  files: Record<string, string>;
}

const toLabel = (s: PackSource) => ({ kind: s.kind, name: sourceLabel(s) });
const fromLabel = (l: { kind: "sample" | "upload"; name: string }): PackSource =>
  l.kind === "sample" ? { kind: "sample", file: l.name } : { kind: "upload", name: l.name };

const fromEntry = (e: Entry): AssetState => ({
  latest: e.latest ? { packId: e.latest.pack_id, source: fromLabel(e.latest.source), overall: e.latest.overall as Overall } : null,
  published: e.published ? { packId: e.published.pack_id, action: e.published.action as PublishAction } : null,
});

export class BackendStore implements DemoStore {
  readonly kind = "backend" as const;
  constructor(
    private readonly cfg: WebConfig,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private async call(path: string, init: RequestInit = {}): Promise<unknown> {
    try {
      return await apiCall(this.cfg, path, init, { key: true, fetchFn: this.fetchFn });
    } catch (e) {
      // An enclave built before these routes answers 404 on the list.
      if (e instanceof EvidenceApiError && e.status === 404 && path === "/assets/latest") {
        throw new EvidenceApiError(
          `The backend at ${this.cfg.evidenceApiUrl} has no /assets routes. Run an enclave from this commit, or set STATE_STORE=memory.`,
          502,
          "backend_state_unsupported",
        );
      }
      throw e;
    }
  }

  async recordInspected(assetId: string, pack: CurrentPack) {
    await this.call(`/assets/${encodeURIComponent(assetId)}/latest`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pack_id: pack.packId, source: toLabel(pack.source) }),
    });
  }

  async list() {
    const { assets } = (await this.call("/assets/latest")) as { assets: Entry[] };
    return new Map(assets.map((e) => [e.asset_id, fromEntry(e)] as const));
  }

  async get(assetId: string) {
    try {
      return fromEntry((await this.call(`/assets/${encodeURIComponent(assetId)}/latest`)) as Entry);
    } catch (e) {
      if (e instanceof EvidenceApiError && e.status === 404) return null;
      throw e;
    }
  }

  async current(assetId: string): Promise<CurrentPack | null> {
    const latest = (await this.get(assetId))?.latest;
    if (!latest) return null;
    const id = encodeURIComponent(latest.packId);
    const [report, bundle] = await Promise.all([
      this.call(`/packs/${id}/report`) as Promise<Report>,
      this.call(`/packs/${id}/bundle`) as Promise<Bundle>,
    ]);
    const files = new Map(Object.entries(bundle.files).map(([name, b64]) => [name, new Uint8Array(Buffer.from(b64, "base64"))] as const));
    return { packId: latest.packId, source: latest.source, files, packSecret: bundle.pack_secret, report };
  }

  async recordPublish() {
    // The enclave records every publish it makes (enclave/src/asset-index.ts, recordingPublish).
  }

  async clear() {
    // Only simulated mode clears, and simulated mode never uses the backend store.
  }
}

// --- the process's store -----------------------------------------------------------------

const g = globalThis as typeof globalThis & { __inquestStore?: DemoStore };

/** The store for this server, chosen by cfg.state. Kept on globalThis so dev reloads keep it. */
export function store(cfg: WebConfig): DemoStore {
  if (g.__inquestStore?.kind !== cfg.state) g.__inquestStore = cfg.state === "backend" ? new BackendStore(cfg) : new MemoryStore();
  return g.__inquestStore;
}
