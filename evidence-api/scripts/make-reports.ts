// Frozen report fixtures for Adii's publisher: fixtures/report_pass.json, report_fail_c02.json.
// code_hash is the real HEAD, so replaying them at that commit matches on every field.
// Refuses to run with uncommitted report-producing code (same rule as the server).
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { loadPackDir } from "../src/ingest.js";
import { runPipeline } from "../src/pipeline.js";
import { realGit } from "../src/config.js";

const head = realGit.head();
const dirty = realGit.dirty();
if (!head || dirty === null) throw new Error("make-reports: cannot read git HEAD/status");
if (dirty.length) {
  console.error(`make-reports: commit report-producing code first; uncommitted:\n  ${dirty.join("\n  ")}`);
  process.exit(1);
}

const FIX = new URL("../../fixtures/", import.meta.url);
const OPTS = { packId: "pk_fixture", packSecret: Buffer.alloc(32, 7), codeHash: head };
for (const [variant, out] of [["clean", "report_pass.json"], ["tampered_owner", "report_fail_c02.json"]]) {
  const pack = await loadPackDir(fileURLToPath(new URL(`packs/${variant}`, FIX)));
  const { report } = runPipeline(pack, OPTS);
  await writeFile(new URL(out, FIX), JSON.stringify(report, null, 2) + "\n");
  console.log(out, report.overall, `tier ${report.tier}`, `code_hash ${head}`);
}
