// The demo's assets and its sample evidence packs (samples/<prefix>-<variant>.zip, built from the
// backend fixtures by `pnpm fixtures`). Every name here is invented; it matches the fixtures.

export type AssetKind = "collectible" | "property";

export interface Asset {
  id: string;
  kind: AssetKind;
  slug: string;
  name: string;
  /** Sample zip prefix: samples/<samplePrefix>-<variant>.zip. */
  samplePrefix: string;
}

export const ASSETS: readonly Asset[] = [
  { id: "INQ-CL-2026-0001", kind: "collectible", slug: "cindermaw", name: "Cindermaw", samplePrefix: "cindermaw" },
  { id: "INQ-CL-2026-0002", kind: "collectible", slug: "pebblewhisk", name: "Pebblewhisk", samplePrefix: "pebblewhisk" },
  { id: "INQ-IN-2026-0001", kind: "property", slug: "mumbai-plot", name: "Plot MND/112/4B", samplePrefix: "property" },
];

export function assetById(id: string): Asset | undefined {
  return ASSETS.find((a) => a.id === id);
}

/** What a sample is, for the Console's sample list. */
export interface SampleInfo {
  file: string;
  asset: Asset;
  variant: string;
  label: string;
  /** What is different about this pack, in a few words. */
  note: string;
}

type Copy = Record<string, { label: string; note: string }>;

const CARD: Copy = {
  clean: { label: "As listed", note: "7 documents from the seller" },
  forged_slab: { label: "Forged slab", note: "Grading certificate doesn't match the vault" },
  owner_mismatch: { label: "Owner mismatch", note: "Insurance names another owner" },
  stale_price: { label: "Stale price", note: "Appraisal from August" },
  expired_insurance: { label: "Expired insurance", note: "Vault policy has lapsed" },
  undisclosed_lien: { label: "Undisclosed lien", note: "$12,000 lien not declared" },
  share_mismatch: { label: "Share count mismatch", note: "Register shows 500 shares" },
  corrupt_file: { label: "Corrupt file", note: "Certificate PDF altered after hashing" },
};

const PROPERTY: Copy = {
  clean: { label: "As listed", note: "5 documents from the seller" },
  tampered_owner: { label: "Tampered owner", note: "Valuation names another owner" },
  undisclosed_lien: { label: "Undisclosed lien", note: "Liabilities understated" },
  stale_appraisal: { label: "Stale appraisal", note: "Valuation over a year old" },
  expired_insurance: { label: "Expired insurance", note: "Policy has lapsed" },
  unit_mismatch: { label: "Unit count mismatch", note: "Register shows 1,200 units" },
  corrupt_file: { label: "Corrupt file", note: "A PDF altered after hashing" },
  wrong_asset: { label: "Wrong asset", note: "Documents for another survey number" },
  signed_clean: { label: "Signed by issuers", note: "Title, valuation and insurance signed" },
  signed_modified_after_signing: { label: "Changed after signing", note: "Insurance edited after its signature" },
  signed_untrusted: { label: "Untrusted signer", note: "Valuation signed under an unknown CA" },
  signed_wrong_digest: { label: "Wrong signature", note: "Valuation carries the title's signature" },
};

const SAMPLE_RE = /^([a-z0-9]+)-([a-z0-9-]+)\.zip$/;

/** Parse a sample file name. Null for anything that isn't a known asset's sample. */
export function sampleInfo(file: string): SampleInfo | null {
  const m = SAMPLE_RE.exec(file);
  if (!m) return null;
  const asset = ASSETS.find((a) => a.samplePrefix === m[1]);
  if (!asset) return null;
  const variant = m[2]!.replace(/-/g, "_");
  const copy = (asset.kind === "property" ? PROPERTY : CARD)[variant];
  const words = variant.replace(/_/g, " ");
  return { file, asset, variant, label: copy?.label ?? words[0]!.toUpperCase() + words.slice(1), note: copy?.note ?? "" };
}

export const sampleFile = (asset: Asset, variant = "clean") => `${asset.samplePrefix}-${variant.replace(/_/g, "-")}.zip`;

/** Clean first, then the failing variants in a stable order. */
export function sortSamples(list: SampleInfo[]): SampleInfo[] {
  const assetOrder = (s: SampleInfo) => ASSETS.indexOf(s.asset);
  return [...list].sort(
    (a, b) => assetOrder(a) - assetOrder(b) || Number(b.variant === "clean") - Number(a.variant === "clean") || a.label.localeCompare(b.label),
  );
}
