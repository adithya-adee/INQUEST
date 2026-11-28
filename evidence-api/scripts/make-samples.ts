// fixtures/ packs -> samples/<asset>-<variant>.zip + samples/README.md. Deterministic; stale or
// orphaned zips are removed. Checked by validate-fixtures.ts (pnpm fixtures:check).
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { SAMPLES, buildSamples } from "./samples.js";

const { zips, readme } = await buildSamples();
await mkdir(SAMPLES, { recursive: true });
for (const f of await readdir(SAMPLES)) {
  if (f.endsWith(".zip") && !zips.has(f)) await rm(new URL(f, SAMPLES));
}
for (const [name, bytes] of zips) await writeFile(new URL(name, SAMPLES), bytes);
await writeFile(new URL("README.md", SAMPLES), readme);
console.log(`samples/: ${zips.size} zips + README.md`);
