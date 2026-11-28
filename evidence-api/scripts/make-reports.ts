// Frozen report fixtures for Adii's publisher (see report-fixtures.ts).
// code_hash is the commit that made each one, so replaying a fixture at that commit matches on every field.
// A fixture that still equals the pipeline at its own code_hash is kept as is; only missing or stale
// fixtures are (re)written, with the current HEAD.
// Refuses to run with uncommitted report-producing code (same rule as the server).
import { readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { Report } from "@inquest/core";
import { loadPackDir } from "../src/ingest.js";
import { runPipeline } from "../src/pipeline.js";
import { realGit } from "../src/config.js";
import { FIXTURE_OPTS, REPORT_FIXTURES } from "./report-fixtures.js";

const head = realGit.head();
const dirty = realGit.dirty();
if (!head || dirty === null) throw new Error("make-reports: cannot read git HEAD/status");
if (dirty.length) {
  console.error(`make-reports: commit report-producing code first; uncommitted:\n  ${dirty.join("\n  ")}`);
  process.exit(1);
}

const FIX = new URL("../../fixtures/", import.meta.url);
const plain = (x: unknown) => JSON.parse(JSON.stringify(x));

async function existing(file: string): Promise<Report | null> {
  try { return Report.parse(JSON.parse(await readFile(new URL(file, FIX), "utf8"))); } catch { return null; }
}

for (const f of REPORT_FIXTURES) {
  const pack = await loadPackDir(fileURLToPath(new URL(f.pack, FIX)));
  const old = await existing(f.file);
  if (old && isDeepStrictEqual(plain(runPipeline(pack, { ...FIXTURE_OPTS, codeHash: old.code_hash }).report), plain(old))) {
    console.log(f.file, "unchanged", `code_hash ${old.code_hash}`);
    continue;
  }
  const { report } = runPipeline(pack, { ...FIXTURE_OPTS, codeHash: head });
  await writeFile(new URL(f.file, FIX), JSON.stringify(report, null, 2) + "\n");
  console.log(f.file, report.overall, `tier ${report.tier}`, `code_hash ${head}`);
}
