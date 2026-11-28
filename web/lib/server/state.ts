// Server memory for the demo, per process: the latest pack inspected for each asset (with its files,
// so the auditor can replay uploads too) and the last publish result per asset. pack_secret stays
// here, on the server; it is never sent to the browser.
import "server-only";
import type { Report } from "@inquest/core";
import type { PublishAction } from "@/lib/shared/chain-types";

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

const g = globalThis as typeof globalThis & {
  __inquestPacks?: Map<string, CurrentPack>;
  __inquestPublishes?: Map<string, LastPublish>;
};

/** Latest pack per asset_id (from the report, so unknown assets are kept too). */
export function packs(): Map<string, CurrentPack> {
  g.__inquestPacks ??= new Map();
  return g.__inquestPacks;
}

/** Last publish per asset_id, to tell "revoked" from "never published" in the Console. */
export function publishes(): Map<string, LastPublish> {
  g.__inquestPublishes ??= new Map();
  return g.__inquestPublishes;
}

export const sourceLabel = (s: PackSource) => (s.kind === "sample" ? s.file : s.name);
