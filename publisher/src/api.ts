// The ONLY report source: GET {EVIDENCE_API_URL}/packs/{id}/report with x-api-key.
// The publisher never attests from caller-supplied JSON.
import { parseReport, type PublisherReport } from "./report.js";

export const PACK_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface ApiConfig {
  baseUrl: string;
  apiKey: string;
  fetch?: typeof globalThis.fetch;
}

export function reportUrl(baseUrl: string, packId: string): string {
  if (!PACK_ID_RE.test(packId)) throw new Error(`invalid pack id ${JSON.stringify(packId)}`);
  const base = new URL(baseUrl);
  if (base.protocol !== "http:" && base.protocol !== "https:") throw new Error(`unsupported API URL ${baseUrl}`);
  return `${base.toString().replace(/\/+$/, "")}/packs/${encodeURIComponent(packId)}/report`;
}

export async function fetchReport(packId: string, cfg: ApiConfig): Promise<PublisherReport> {
  if (!cfg.apiKey) throw new Error("API key is required");
  const doFetch = cfg.fetch ?? globalThis.fetch;
  const res = await doFetch(reportUrl(cfg.baseUrl, packId), {
    method: "GET",
    headers: { "x-api-key": cfg.apiKey, accept: "application/json" },
    redirect: "error",
  });
  if (!res.ok) throw new Error(`evidence API returned ${res.status} for pack ${packId}`);
  const report = parseReport(await res.json());
  // Never act on a report for a different pack (misrouted or cached response).
  if (report.pack_id !== packId) {
    throw new Error(`evidence API returned the report for pack ${report.pack_id}, not ${packId}`);
  }
  return report;
}
