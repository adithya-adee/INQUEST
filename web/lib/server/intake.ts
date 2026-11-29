// One path from a zip to a report, for uploads, samples and Reset demo alike:
// safe unzip -> POST /packs -> POST /packs/:id/run -> remember it as the asset's latest pack.
// The report's own asset_id decides which asset it is; unknown asset IDs are fine.
import "server-only";
import { createHash } from "node:crypto";
import type { Report } from "@inquest/core";
import { assetById } from "@/lib/shared/catalog";
import type { WebConfig } from "./config";
import { EvidenceApiError, formFromFiles, inspectForm } from "./evidence";
import { BadRequest } from "./http";
import type { DemoStore, PackSource } from "./state";
import { UnzipError, safeUnzip } from "./unzip";

export interface IntakeResult {
  packId: string;
  assetId: string;
  /** Whether the asset is one the demo knows (it has a slab or a plot to show). */
  known: boolean;
  report: Report;
  runMs: number;
  source: PackSource;
  /** The pack's documents (not the manifest) with the first 8 hex of their SHA-256, for display. */
  documents: { name: string; fingerprint: string }[];
}

export async function inspectZip(
  cfg: WebConfig,
  zip: Uint8Array,
  source: PackSource,
  store: DemoStore,
  inspect: typeof inspectForm = inspectForm,
): Promise<IntakeResult> {
  let files: Map<string, Uint8Array>;
  try {
    files = safeUnzip(zip).files;
  } catch (e) {
    if (e instanceof UnzipError) throw new BadRequest(e.message);
    throw e;
  }
  let result: Awaited<ReturnType<typeof inspectForm>>;
  try {
    result = await inspect(cfg, formFromFiles(files));
  } catch (e) {
    // 422 invalid_manifest: the manifest, or the files it lists, didn't pass the API's checks.
    if (e instanceof EvidenceApiError && e.status === 422) throw new BadRequest(`The manifest isn't valid: ${e.message}`);
    if (e instanceof EvidenceApiError && e.status === 413) throw new BadRequest(`The evidence API refused the pack as too large: ${e.message}`);
    throw e;
  }
  const assetId = result.report.asset_id;
  await store.recordInspected(assetId, { packId: result.packId, source, files, packSecret: result.packSecret, report: result.report });
  return { packId: result.packId, assetId, known: Boolean(assetById(assetId)), report: result.report, runMs: result.runMs, source, documents: documentsOf(files) };
}

export function documentsOf(files: ReadonlyMap<string, Uint8Array>): IntakeResult["documents"] {
  return [...files]
    .filter(([name]) => name !== "manifest.json")
    .map(([name, bytes]) => ({ name, fingerprint: createHash("sha256").update(bytes).digest("hex").slice(0, 8) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
