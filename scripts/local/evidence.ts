// Minimal evidence API client for the demo (docs/evidence-api.md).
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface Upload {
  pack_id: string;
  asset_id: string;
  pack_secret: string;
}

export interface RunReport {
  asset_id: string;
  overall: "PASS" | "FAIL" | "REVIEW";
  tier: number;
  checks_bitmap: number;
  checks: { id: string; status: string; detail: string }[];
  nav: { currency: string; total_minor: number | string };
  evidence_root: string;
  inputs_hash: string;
  code_hash: string;
}

const base = (url: string) => url.replace(/\/+$/, "");

async function json<T>(res: Response, what: string): Promise<T> {
  const text = await res.text();
  if (!res.ok) throw new Error(`${what} returned ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

export async function health(apiUrl: string): Promise<{ status: string; code_hash: string } | null> {
  try {
    const res = await fetch(`${base(apiUrl)}/health`, { signal: AbortSignal.timeout(2_000) });
    return res.ok ? ((await res.json()) as { status: string; code_hash: string }) : null;
  } catch {
    return null;
  }
}

/** `apiKey`: sent as x-api-key (an enclave started with ENCLAVE_WRITE_REQUIRES_API_KEY=1 needs it; the evidence API ignores it). */
const keyHeaders = (apiKey?: string): Record<string, string> => (apiKey ? { "x-api-key": apiKey } : {});

/** POST /packs: the manifest plus every file it lists, from a pack folder. */
export async function uploadPack(apiUrl: string, packDir: string, apiKey?: string): Promise<Upload> {
  const manifestText = await readFile(join(packDir, "manifest.json"), "utf8");
  const manifest = JSON.parse(manifestText) as { files: { name: string }[] };
  const form = new FormData();
  form.append("manifest", manifestText);
  for (const f of manifest.files) {
    form.append("files", new Blob([await readFile(join(packDir, f.name))], { type: "application/pdf" }), f.name);
  }
  return json<Upload>(await fetch(`${base(apiUrl)}/packs`, { method: "POST", body: form, headers: keyHeaders(apiKey) }), "POST /packs");
}

export async function runPack(apiUrl: string, packId: string, apiKey?: string): Promise<RunReport> {
  return json<RunReport>(
    await fetch(`${base(apiUrl)}/packs/${encodeURIComponent(packId)}/run`, { method: "POST", headers: keyHeaders(apiKey) }),
    `POST /packs/${packId}/run`,
  );
}
