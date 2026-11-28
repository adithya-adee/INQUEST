// packs.yaml -> fixtures/packs/<variant>/ (real estate) and
// fixtures/collectibles/<card>/<variant>/ (collectibles), each {*.pdf, manifest.json}. Deterministic.
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { parse } from "yaml";
import { sha256, hex } from "@inquest/core";
import { renderPdf } from "../src/pdf.js";
import { parseDate } from "../src/util.js";

const FIX = new URL("../../fixtures/", import.meta.url);
const spec = parse(await readFile(new URL("packs.yaml", FIX), "utf8"));

function setPath(obj: any, path: string, value: unknown) {
  const keys = path.split(/(?<!\\)\./).map((k) => k.replace(/\\\./g, "."));
  let o = obj;
  for (const k of keys.slice(0, -1)) {
    if (!(k in o)) throw new Error(`bad path ${path} at ${k}`);
    o = o[k];
  }
  if (!(keys.at(-1)! in o)) throw new Error(`bad path ${path}`);
  o[keys.at(-1)!] = value;
}

async function writePacks(base: any, variants: Record<string, Record<string, any>>, root: string) {
  for (const [variant, overrides] of Object.entries(variants)) {
    const p = structuredClone(base);
    const corrupt = overrides.$corrupt as string | undefined;
    for (const [path, v] of Object.entries(overrides)) if (path !== "$corrupt") setPath(p, path, v);
    const dir = new URL(`${root}${variant}/`, FIX);
    await mkdir(dir, { recursive: true });
    const files = [];
    for (const [name, d] of Object.entries<any>(p.docs)) {
      const bytes = await renderPdf(d.heading, Object.fromEntries(Object.entries(d.fields).map(([k, v]) => [k, String(v)])));
      files.push({ name, doc_type: d.doc_type, sha256: hex(sha256(bytes)) });
      // corrupt_file: bytes change in transit after the manifest hash was taken
      const out = name === corrupt ? Buffer.concat([Buffer.from(bytes), Buffer.from("\n%corrupted\n")]) : bytes;
      await writeFile(new URL(name, dir), out);
    }
    const asOf = parseDate(p.manifest.as_of);
    if (asOf === null) throw new Error("bad as_of");
    const manifest = { ...p.manifest, as_of: asOf, files };
    await writeFile(new URL("manifest.json", dir), JSON.stringify(manifest, null, 2) + "\n");
    console.log(`${root}${variant}`);
  }
}

await rm(new URL("packs/", FIX), { recursive: true, force: true });
await writePacks(spec.base, spec.variants, "packs/");

await rm(new URL("collectibles/", FIX), { recursive: true, force: true });
for (const [card, c] of Object.entries<any>(spec.collectibles ?? {})) {
  await writePacks(c.base, c.variants, `collectibles/${card}/`);
}
