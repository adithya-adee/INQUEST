// packs.yaml -> fixtures/packs/<variant>/ (real estate) and
// fixtures/collectibles/<card>/<variant>/ (collectibles), each {*.pdf, manifest.json}. Deterministic.
import { readFile, writeFile, mkdir, rm, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { parse } from "yaml";
import { sha256, hex } from "@inquest/core";
import { renderPdf } from "../src/pdf.js";
import { parseDate } from "../src/util.js";
import { packSigner, testKeysAvailable } from "./sign-packs.js";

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

// C08 signed packs are committed. The TEST signing keys are not in the repo, so without them
// (CI, fresh clones) the signed packs are kept as committed instead of being re-signed.
const canSign = testKeysAvailable();

/** rm -r root, except committed signed variants when the keys are absent. */
async function clean(root: string, variants: Record<string, Record<string, any>>) {
  const dir = new URL(root, FIX);
  if (!existsSync(dir)) return;
  for (const d of await readdir(dir)) {
    if (!canSign && variants[d]?.$sign) continue;
    await rm(new URL(`${d}/`, dir), { recursive: true, force: true });
  }
}

async function writePacks(base: any, variants: Record<string, Record<string, any>>, root: string) {
  for (const [variant, overrides] of Object.entries(variants)) {
    if (overrides.$sign && !canSign) {
      if (!existsSync(new URL(`${root}${variant}/manifest.json`, FIX))) throw new Error(`${root}${variant} is missing and the C08 test keys are not available to re-sign it`);
      console.log(`${root}${variant} (kept as committed: C08 test keys not present)`);
      continue;
    }
    const p = structuredClone(base);
    const corrupt = overrides.$corrupt as string | undefined;
    for (const [path, v] of Object.entries(overrides)) if (!path.startsWith("$")) setPath(p, path, v);
    const sign = packSigner(overrides); // C08: $sign, $contents_from, $append_after_signing
    const dir = new URL(`${root}${variant}/`, FIX);
    await mkdir(dir, { recursive: true });
    const files = [];
    for (const [name, d] of Object.entries<any>(p.docs)) {
      const bytes = await sign(name, await renderPdf(d.heading, Object.fromEntries(Object.entries(d.fields).map(([k, v]) => [k, String(v)]))));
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

await clean("packs/", spec.variants);
await writePacks(spec.base, spec.variants, "packs/");

const cards = spec.collectibles ?? {};
if (existsSync(new URL("collectibles/", FIX))) {
  for (const d of await readdir(new URL("collectibles/", FIX))) if (!(d in cards)) await rm(new URL(`collectibles/${d}/`, FIX), { recursive: true, force: true });
}
for (const [card, c] of Object.entries<any>(cards)) {
  await clean(`collectibles/${card}/`, c.variants);
  await writePacks(c.base, c.variants, `collectibles/${card}/`);
}
