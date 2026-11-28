// Fixture validation (plan §6.3, §6.4). Exits 1 if any committed fixture is stale or invalid:
//   - report_*.json parse as Report and equal a fresh pipeline run (same secret, pack_id and
//     the fixture's own code_hash), so a code change that alters reports fails CI until
//     `pnpm fixtures` is re-run;
//   - report.schema.json equals the JSON Schema exported from the zod Report;
//   - every Merkle vector's root recomputes and every proof verifies.
// Packs are checked separately in CI by regenerating them and running git diff.
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { Report, buildTree, hex, reportJsonSchema, verifyProof } from "@inquest/core";
import { loadPackDir } from "../src/ingest.js";
import { runPipeline } from "../src/pipeline.js";

const FIX = new URL("../../fixtures/", import.meta.url);
const read = async (p: string) => JSON.parse(await readFile(new URL(p, FIX), "utf8"));
const problems: string[] = [];
const ok = (msg: string) => console.log(`ok   ${msg}`);

for (const [variant, file, overall] of [["clean", "report_pass.json", "PASS"], ["tampered_owner", "report_fail_c02.json", "FAIL"]]) {
  const parsed = Report.safeParse(await read(file));
  if (!parsed.success) {
    problems.push(`${file}: not a valid Report: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    continue;
  }
  const fixture = parsed.data;
  if (fixture.overall !== overall) problems.push(`${file}: overall is ${fixture.overall}, expected ${overall}`);
  if (!/^[0-9a-f]{40}$/.test(fixture.code_hash)) problems.push(`${file}: code_hash ${fixture.code_hash} is not a full commit`);
  const pack = await loadPackDir(fileURLToPath(new URL(`packs/${variant}`, FIX)));
  const fresh = runPipeline(pack, { packId: "pk_fixture", packSecret: Buffer.alloc(32, 7), codeHash: fixture.code_hash }).report;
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

if (problems.length) {
  for (const p of problems) console.error(`FAIL ${p}`);
  process.exit(1);
}
console.log("fixtures valid");
