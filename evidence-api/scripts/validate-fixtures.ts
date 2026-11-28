// Fixture validation (plan §6.3, §6.4). Exits 1 if any committed fixture is stale or invalid:
//   - report_*.json parse as Report and equal a fresh pipeline run (same secret, pack_id and
//     the fixture's own code_hash), so a code change that alters reports fails CI until
//     `pnpm fixtures` is re-run;
//   - report.schema.json equals the JSON Schema exported from the zod Report;
//   - every Merkle vector's root recomputes and every proof verifies.
//   - samples/*.zip and samples/README.md equal a fresh build from the packs (deterministic zips).
// Packs are checked separately in CI by regenerating them and running git diff.
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { Report, buildTree, hex, reportJsonSchema, verifyProof } from "@inquest/core";
import { loadPackDir } from "../src/ingest.js";
import { runPipeline } from "../src/pipeline.js";
import { FIXTURE_OPTS, REPORT_FIXTURES } from "./report-fixtures.js";
import { readdir } from "node:fs/promises";
import { SAMPLES, buildSamples } from "./samples.js";

const FIX = new URL("../../fixtures/", import.meta.url);
const read = async (p: string) => JSON.parse(await readFile(new URL(p, FIX), "utf8"));
const problems: string[] = [];
const ok = (msg: string) => console.log(`ok   ${msg}`);

for (const { pack: packPath, file, overall } of REPORT_FIXTURES) {
  const parsed = Report.safeParse(await read(file));
  if (!parsed.success) {
    problems.push(`${file}: not a valid Report: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    continue;
  }
  const fixture = parsed.data;
  if (fixture.overall !== overall) problems.push(`${file}: overall is ${fixture.overall}, expected ${overall}`);
  if (!/^[0-9a-f]{40}$/.test(fixture.code_hash)) problems.push(`${file}: code_hash ${fixture.code_hash} is not a full commit`);
  const pack = await loadPackDir(fileURLToPath(new URL(packPath, FIX)));
  const fresh = runPipeline(pack, { ...FIXTURE_OPTS, codeHash: fixture.code_hash }).report;
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(fresh)), JSON.parse(JSON.stringify(fixture)))) {
    const diff = Object.keys(fresh).filter((k) => !isDeepStrictEqual((fresh as any)[k], (fixture as any)[k]));
    problems.push(`${file}: stale, differs from the pipeline in ${diff.join(", ")}; commit the code, then run pnpm fixtures`);
  } else ok(`${file} matches the pipeline (${fixture.overall}, tier ${fixture.tier})`);
}

if (!isDeepStrictEqual(await read("report.schema.json"), reportJsonSchema())) {
  problems.push("report.schema.json: differs from the zod Report; run pnpm fixtures");
} else ok("report.schema.json matches the zod Report");

const vec = await read("vectors/merkle.json");
for (const v of vec.vectors) {
  const root = hex(buildTree(v.records, Buffer.from(v.pack_secret, "hex")).root);
  if (root !== v.root) problems.push(`merkle ${v.leaves} leaves: root ${v.root} recomputes as ${root}`);
  const bad = v.proofs.filter((p: Parameters<typeof verifyProof>[0]) => !verifyProof(p, v.root));
  if (bad.length) problems.push(`merkle ${v.leaves} leaves: ${bad.length} proofs do not verify`);
}
if (!problems.some((p) => p.startsWith("merkle"))) ok(`merkle vectors (${vec.vectors.map((v: { leaves: number }) => v.leaves).join(", ")} leaves)`);

{
  const { zips, readme } = await buildSamples();
  const before = problems.length;
  const onDisk = new Set((await readdir(SAMPLES).catch(() => [] as string[])).filter((f) => f.endsWith(".zip")));
  for (const [name, bytes] of zips) {
    const got = await readFile(new URL(name, SAMPLES)).catch(() => null);
    if (!got) problems.push(`samples/${name}: missing; run pnpm fixtures`);
    else if (!got.equals(bytes)) problems.push(`samples/${name}: stale, differs from its pack; run pnpm fixtures`);
  }
  for (const f of onDisk) if (!zips.has(f)) problems.push(`samples/${f}: no pack in fixtures/ makes it; run pnpm fixtures`);
  const readmeOnDisk = await readFile(new URL("README.md", SAMPLES), "utf8").catch(() => null);
  if (readmeOnDisk !== readme) problems.push("samples/README.md: stale; run pnpm fixtures");
  if (problems.length === before) ok(`samples/: ${zips.size} zips and README.md match the packs`);
}

if (problems.length) {
  for (const p of problems) console.error(`FAIL ${p}`);
  process.exit(1);
}
console.log("fixtures valid");
