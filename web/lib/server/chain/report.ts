import "server-only";
import { fetchReport, type PublisherReport } from "@inquest/publisher";
import type { WebConfig } from "../config";
import { apiUnreachable } from "../evidence";

/** The publisher's fetchReport (the only report source), with a readable error when the API is down. */
export async function pullReport(cfg: WebConfig, packId: string, fetchImpl?: typeof fetch): Promise<PublisherReport> {
  try {
    return await fetchReport(packId, { baseUrl: cfg.evidenceApiUrl, apiKey: cfg.apiKey, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  } catch (e) {
    if (e instanceof TypeError && /fetch failed/i.test(e.message)) throw apiUnreachable(cfg.evidenceApiUrl);
    throw e;
  }
}
