// Which pack is current for each asset (the last one inspected). In-memory per process.
import "server-only";

export interface CurrentPack {
  packId: string;
  scenario: string;
}

const g = globalThis as typeof globalThis & { __inquestPacks?: Map<string, CurrentPack> };

export function packs(): Map<string, CurrentPack> {
  g.__inquestPacks ??= new Map();
  return g.__inquestPacks;
}
