// Thin client for the evidence API. Uploads packs, runs them and fetches proofs.
// The API key is attached here and never leaves the server.
import "server-only";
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

/**
 * One evidence API call. x-api-key is sent on every call when API_KEY is set: a public backend (the
 * Render enclave, ENCLAVE_WRITE_REQUIRES_API_KEY) also wants it on POST /packs and /run. With `key`,
 * a missing API_KEY is an error. JSON body back, or EvidenceApiError.
 */
export async function apiCall(
  cfg: WebConfig,
  path: string,
  init: RequestInit = {},
  opts: { key?: boolean; fetchFn?: typeof fetch } = {},
): Promise<unknown> {
  const headers = { ...(init.headers as Record<string, string> | undefined), ...(opts.key || cfg.apiKey ? withKey(cfg) : {}) };
  let res: Response;
  try {
    res = await (opts.fetchFn ?? fetch)(`${cfg.evidenceApiUrl}${path}`, { ...init, headers, cache: "no-store", redirect: "error" });
  } catch {
    throw apiUnreachable(cfg.evidenceApiUrl);
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!res.ok) {
    throw new EvidenceApiError(body.message ?? `evidence API returned ${res.status}`, res.status, body.error ?? "api_error");
  }
  return body;
}

function withKey(cfg: WebConfig): Record<string, string> {
  if (!cfg.apiKey) throw new EvidenceApiError("API_KEY is not set for the web server (see web/.env.example).", 500, "no_api_key");
  return { "x-api-key": cfg.apiKey };
}

/**
 * The multipart body for POST /packs from a pack's files: the manifest, then every other file.
 * Files the manifest doesn't list are passed through; the evidence API decides what it accepts.
 */
export function formFromFiles(files: ReadonlyMap<string, Uint8Array>): FormData {
  const manifest = files.get("manifest.json");
  if (!manifest) throw new Error("pack has no manifest.json");
  const form = new FormData();
  form.append("manifest", Buffer.from(manifest).toString("utf8"));
  for (const [name, bytes] of files) {
    if (name !== "manifest.json") form.append("file", new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), name);
  }
  return form;
}

export async function uploadForm(cfg: WebConfig, form: FormData): Promise<{ pack_id: string; asset_id: string; pack_secret: string }> {
  return (await apiCall(cfg, "/packs", { method: "POST", body: form })) as { pack_id: string; asset_id: string; pack_secret: string };
}

export async function runPack(cfg: WebConfig, packId: string): Promise<Report> {
  return (await apiCall(cfg, `/packs/${encodeURIComponent(packId)}/run`, { method: "POST" })) as Report;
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
  return (await apiCall(cfg, path, {}, { key: true })) as ProofResponse;
}

export async function health(cfg: WebConfig): Promise<{ status: string; code_hash: string }> {
  return (await apiCall(cfg, "/health")) as { status: string; code_hash: string };
}
