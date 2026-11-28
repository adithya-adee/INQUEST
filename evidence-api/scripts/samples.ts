// Sample evidence packs as zips (samples/<asset>-<variant>.zip) plus samples/README.md.
// Every pack under fixtures/packs (real estate) and fixtures/collectibles/<card> becomes one zip:
// manifest.json first, then the PDFs by name, all at the top level. Deterministic (see src/zip.ts).
// The README's expected results come from running the real pipeline on each pack, so the table
// can't drift from what the Console shows. Used by make-samples.ts and validate-fixtures.ts.
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadPackDir } from "../src/ingest.js";
import { runPipeline } from "../src/pipeline.js";
import { writeZip, type ZipEntry } from "../src/zip.js";
import { FIXTURE_OPTS } from "./report-fixtures.js";

export const FIXTURES = new URL("../../fixtures/", import.meta.url);
export const SAMPLES = new URL("../../samples/", import.meta.url);

export interface Sample {
  /** samples/<file> */
  file: string;
  /** Repo-relative pack directory. */
  dir: string;
  asset: string;
  variant: string;
  /** What is wrong with it, in a few words. */
  what: string;
}

/** Asset label per zip prefix, for the README. */
const ASSET_LABEL: Record<string, string> = {
  cindermaw: "Cindermaw (card, INQ-CL-2026-0001)",
  pebblewhisk: "Pebblewhisk (card, INQ-CL-2026-0002)",
  property: "Property MND/112/4B (INQ-IN-2026-0001)",
};

/** What each variant changes. Unknown variants (e.g. new signed packs) fall back to their name. */
const WHAT: Record<string, Record<string, string>> = {
  property: {
    clean: "Nothing: the five documents agree",
    corrupt_file: "A PDF was altered after its fingerprint was taken",
    expired_insurance: "The insurance policy ended the day before as_of",
    stale_appraisal: "The valuation is more than 12 months old",
    tampered_owner: "The valuation names a different owner",
    undisclosed_lien: "Outstanding liabilities differ from what was declared",
    unit_mismatch: "The unit register shows a different unit count",
    wrong_asset: "The documents are for a different survey number",
    signed_clean: "Title, appraisal and insurance signed by trusted issuers",
    signed_modified_after_signing: "Insurance changed after it was signed",
    signed_untrusted: "Appraisal signed under an untrusted CA",
    signed_wrong_digest: "Appraisal carries the title's signature",
  },
  card: {
    clean: "Nothing: the seven documents agree",
    corrupt_file: "The grading certificate PDF was altered after its fingerprint was taken",
    expired_insurance: "The vault insurance policy has lapsed",
    forged_slab: "The grading certificate number doesn't match the vault receipt",
    owner_mismatch: "The insurance names a different owner",
    share_mismatch: "The share register shows a different share count",
    stale_price: "The price appraisal is more than 90 days old",
    undisclosed_lien: "A lien exists that the seller didn't declare",
  },
};

const slug = (s: string) => s.replace(/_/g, "-");

async function dirs(url: URL): Promise<string[]> {
  if (!existsSync(url)) return [];
  return (await readdir(url, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
}

export async function listSamples(): Promise<Sample[]> {
  const out: Sample[] = [];
  for (const v of await dirs(new URL("packs/", FIXTURES))) {
    out.push({ file: `property-${slug(v)}.zip`, dir: `fixtures/packs/${v}`, asset: "property", variant: v, what: WHAT.property![v] ?? v });
  }
  for (const card of await dirs(new URL("collectibles/", FIXTURES))) {
    for (const v of await dirs(new URL(`collectibles/${card}/`, FIXTURES))) {
      out.push({ file: `${card}-${slug(v)}.zip`, dir: `fixtures/collectibles/${card}/${v}`, asset: card, variant: v, what: WHAT.card![v] ?? v });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

/** manifest.json first, then the manifest's files by name. */
export async function zipPack(dir: string): Promise<Buffer> {
  const base = new URL(`../../${dir}/`, import.meta.url);
  const manifest = await readFile(new URL("manifest.json", base));
  const names = (JSON.parse(manifest.toString("utf8")) as { files: { name: string }[] }).files.map((f) => f.name).sort();
  const entries: ZipEntry[] = [{ name: "manifest.json", data: manifest }];
  for (const n of names) entries.push({ name: n, data: await readFile(new URL(n, base)) });
  return writeZip(entries);
}

async function expected(dir: string): Promise<string> {
  const pack = await loadPackDir(fileURLToPath(new URL(`../../${dir}/`, import.meta.url)));
  const r = runPipeline(pack, { ...FIXTURE_OPTS, codeHash: "0".repeat(40) }).report;
  const bad = r.checks.filter((c) => c.status !== "verified").map((c) => `${c.id} ${c.status.replace(/_/g, " ")}`);
  return `${r.overall}${bad.length ? ` (${bad.join(", ")})` : ""}, tier ${r.tier}`;
}

export async function buildSamples(): Promise<{ zips: Map<string, Buffer>; readme: string }> {
  const samples = await listSamples();
  const zips = new Map<string, Buffer>();
  const rows: string[] = [];
  let lastAsset = "";
  for (const s of samples) {
    zips.set(s.file, await zipPack(s.dir));
    if (s.asset !== lastAsset) {
      rows.push("", `### ${ASSET_LABEL[s.asset] ?? s.asset}`, "", "| Sample | What's wrong | Expected result |", "|---|---|---|");
      lastAsset = s.asset;
    }
    rows.push(`| [\`${s.file}\`](${s.file}) | ${s.what} | ${await expected(s.dir)} |`);
  }
  const readme = [
    "# Sample evidence packs",
    "",
    "Every evidence pack in `fixtures/`, zipped the way the INQUEST Console takes it: `manifest.json` and",
    "the PDFs at the top level, no folder. Download one, upload it in the Console (`/console`), and compare",
    "the report with the expected result below. All data is synthetic.",
    "",
    "Generated by `pnpm fixtures` (`evidence-api/scripts/make-samples.ts`); `pnpm fixtures:check` fails if",
    "a zip or this file is stale. The zips are deterministic: stored (not compressed), entries in a fixed",
    "order, every timestamp 1980-01-01.",
    "",
    "Expected results list every check that isn't `verified`. Tier is the weakest required check's tier.",
    "`wrong_asset` is for an asset ID the marketplace doesn't list; the Console still shows its report.",
    ...rows,
    "",
    "## Tamper with one yourself",
    "",
    "Unzip `cindermaw-clean.zip`, change any byte of one PDF (for example append a space), zip the files",
    "again (not the folder) and upload it. C01 fails: the file no longer matches the fingerprint in",
    "`manifest.json`.",
    "",
  ].join("\n");
  return { zips, readme };
}
