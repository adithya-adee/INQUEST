// Which pack is current for each asset (the last one inspected). In-memory per process.
// pack_secret stays here, on the server, for replay; it is never sent to the browser.
import "server-only";
import type { Report } from "@inquest/core";

export interface CurrentPack {
  packId: string;
  scenario: string;
  /** Repo-relative pack directory, when the pack came from fixtures (replay needs the files). */
  dir: string | null;
  packSecret: string;
  report: Report;
}

const g = globalThis as typeof globalThis & { __inquestPacks?: Map<string, CurrentPack> };

export function packs(): Map<string, CurrentPack> {
  g.__inquestPacks ??= new Map();
  return g.__inquestPacks;
}
