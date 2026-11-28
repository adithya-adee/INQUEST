// Thin client for the evidence API. Uploads fixture packs, runs them and fetches proofs.
// The API key is attached here and never leaves the server.
import "server-only";
import { readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { MerkleProof, Report } from "@inquest/core";
import type { WebConfig } from "./config";

export class EvidenceApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
  }
}

export interface InspectResult {
  packId: string;
  /** Server-only: needed for replay. Never sent to the browser. */
  packSecret: string;
  report: Report;
  /** Wall time of POST /packs/:id/run as measured by this server, in ms. */
  runMs: number;
  /** Wall time of the upload, in ms. */
  uploadMs: number;
}

export type ProofResponse = MerkleProof & { pack_id: string; record_id: string };

export const apiUnreachable = (url: string) =>
  new EvidenceApiError(
    `The evidence API isn't running at ${url}. Start it with \`pnpm --filter @inquest/evidence-api start\`, then try again.`,
    503,
    "api_unreachable",
  );

async function call(cfg: WebConfig, path: string, init: RequestInit = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${cfg.evidenceApiUrl}${path}`, { ...init, cache: "no-store", redirect: "error" });
  } catch {
    throw apiUnreachable(cfg.evidenceApiUrl);
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!res.ok) {
    throw new EvidenceApiError(body.message ?? `evidence API returned ${res.status}`, res.status, body.error ?? "api_error");
  }
  return body;
}

const withKey = (cfg: WebConfig): HeadersInit => {
  if (!cfg.apiKey) throw new EvidenceApiError("API_KEY is not set for the web server (see web/.env.example).", 500, "no_api_key");
  return { "x-api-key": cfg.apiKey };
};

/** Resolve a repo-relative pack directory, refusing anything outside fixtures/. */
export function packDirPath(cfg: WebConfig, dir: string): string {
  const fixtures = resolve(cfg.repoRoot, "fixtures");
  const full = resolve(cfg.repoRoot, dir);
  if (!full.startsWith(fixtures + sep)) throw new Error(`pack directory ${dir} is outside fixtures/`);
  return full;
}

/** Build the multipart body from a pack directory: manifest.json plus every file it lists. */
export async function packForm(dirPath: string): Promise<FormData> {
  const manifestRaw = await readFile(join(dirPath, "manifest.json"), "utf8");
  const manifest = JSON.parse(manifestRaw) as { files: { name: string }[] };
  const form = new FormData();
  form.append("manifest", manifestRaw);
  for (const f of manifest.files) {
    const bytes = await readFile(join(dirPath, f.name)).catch(() => null);
    if (bytes) form.append("file", new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), f.name);
  }
  return form;
}

export async function uploadForm(cfg: WebConfig, form: FormData): Promise<{ pack_id: string; asset_id: string; pack_secret: string }> {
  return (await call(cfg, "/packs", { method: "POST", body: form })) as { pack_id: string; asset_id: string; pack_secret: string };
}

export async function runPack(cfg: WebConfig, packId: string): Promise<Report> {
  return (await call(cfg, `/packs/${encodeURIComponent(packId)}/run`, { method: "POST" })) as Report;
}

export async function inspectForm(cfg: WebConfig, form: FormData): Promise<InspectResult> {
  const t0 = performance.now();
  const { pack_id, pack_secret } = await uploadForm(cfg, form);
  const t1 = performance.now();
  const report = await runPack(cfg, pack_id);
  const t2 = performance.now();
  return { packId: pack_id, packSecret: pack_secret, report, uploadMs: Math.round(t1 - t0), runMs: Math.round(t2 - t1) };
}

export async function fetchProof(cfg: WebConfig, packId: string, recordId: string): Promise<ProofResponse> {
  const path = `/packs/${encodeURIComponent(packId)}/proof/${encodeURIComponent(recordId)}`;
  return (await call(cfg, path, { headers: withKey(cfg) })) as ProofResponse;
}

export async function health(cfg: WebConfig): Promise<{ status: string; code_hash: string }> {
  return (await call(cfg, "/health")) as { status: string; code_hash: string };
}
