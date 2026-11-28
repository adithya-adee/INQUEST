// The demo's assets and the evidence packs the presenter can choose. Pack directories are
// repo-relative fixture folders (manifest.json + PDFs) that the server uploads as-is.
// Every name here is invented; it matches the backend fixtures.

export type AssetKind = "collectible" | "property";

export interface Scenario {
  key: string;
  label: string;
  /** Repo-relative pack directory. */
  dir: string;
}

export interface Asset {
  id: string;
  kind: AssetKind;
  slug: string;
  name: string;
  scenarios: readonly Scenario[];
}

export const ASSETS: readonly Asset[] = [
  {
    id: "INQ-CL-2026-0001",
    kind: "collectible",
    slug: "cindermaw",
    name: "Cindermaw",
    scenarios: [
      { key: "clean", label: "As listed", dir: "fixtures/collectibles/cindermaw/clean" },
      { key: "forged_slab", label: "Forged slab", dir: "fixtures/collectibles/cindermaw/forged_slab" },
      { key: "owner_mismatch", label: "Owner mismatch", dir: "fixtures/collectibles/cindermaw/owner_mismatch" },
      { key: "stale_price", label: "Stale price", dir: "fixtures/collectibles/cindermaw/stale_price" },
      { key: "expired_insurance", label: "Expired insurance", dir: "fixtures/collectibles/cindermaw/expired_insurance" },
      { key: "undisclosed_lien", label: "Undisclosed lien", dir: "fixtures/collectibles/cindermaw/undisclosed_lien" },
      { key: "share_mismatch", label: "Share count mismatch", dir: "fixtures/collectibles/cindermaw/share_mismatch" },
      { key: "corrupt_file", label: "Corrupt file", dir: "fixtures/collectibles/cindermaw/corrupt_file" },
    ],
  },
  {
    id: "INQ-CL-2026-0002",
    kind: "collectible",
    slug: "pebblewhisk",
    name: "Pebblewhisk",
    scenarios: [{ key: "clean", label: "As listed", dir: "fixtures/collectibles/pebblewhisk/clean" }],
  },
  {
    id: "INQ-IN-2026-0001",
    kind: "property",
    slug: "mumbai-plot",
    name: "Plot MND/112/4B",
    scenarios: [
      { key: "clean", label: "As listed", dir: "fixtures/packs/clean" },
      { key: "tampered_owner", label: "Tampered owner", dir: "fixtures/packs/tampered_owner" },
      { key: "undisclosed_lien", label: "Undisclosed lien", dir: "fixtures/packs/undisclosed_lien" },
      { key: "stale_appraisal", label: "Stale appraisal", dir: "fixtures/packs/stale_appraisal" },
      { key: "expired_insurance", label: "Expired insurance", dir: "fixtures/packs/expired_insurance" },
    ],
  },
];

export function assetById(id: string): Asset | undefined {
  return ASSETS.find((a) => a.id === id);
}

export function scenarioFor(assetId: string, key: string): Scenario | undefined {
  return assetById(assetId)?.scenarios.find((s) => s.key === key);
}
