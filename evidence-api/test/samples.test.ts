// Deterministic zips (src/zip.ts) and the committed samples/ (scripts/samples.ts).
import { describe, it, expect } from "vitest";
import { readFile, readdir } from "node:fs/promises";
import { crc32 } from "node:zlib";
import { writeZip } from "../src/zip.js";
import { SAMPLES, buildSamples, listSamples, zipPack } from "../scripts/samples.js";

/** Minimal central-directory reader for assertions (the real, hardened reader is in web/). */
function entries(zip: Buffer) {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    const nameLen = zip.readUInt16LE(p + 28);
    const name = zip.toString("utf8", p + 46, p + 46 + nameLen);
    const local = zip.readUInt32LE(p + 42);
    const size = zip.readUInt32LE(p + 24);
    const dataAt = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    out.push({
      name, method: zip.readUInt16LE(p + 10), time: zip.readUInt16LE(p + 12), date: zip.readUInt16LE(p + 14),
      crc: zip.readUInt32LE(p + 16), external: zip.readUInt32LE(p + 38), data: zip.subarray(dataAt, dataAt + size),
    });
    p += 46 + nameLen + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  return out;
}

const files = [
  { name: "manifest.json", data: Buffer.from('{"a":1}') },
  { name: "b.pdf", data: Buffer.from("%PDF-1.7 b") },
];

describe("writeZip", () => {
  it("is byte-identical for the same input", () => {
    expect(writeZip(files).equals(writeZip(files))).toBe(true);
  });

  it("changes when any byte of any file changes", () => {
    const changed = [files[0]!, { name: "b.pdf", data: Buffer.from("%PDF-1.7 c") }];
    expect(writeZip(changed).equals(writeZip(files))).toBe(false);
  });

  it("stores entries in the given order, uncompressed, at the DOS epoch, with no Unix modes", () => {
    const e = entries(writeZip(files));
    expect(e.map((x) => x.name)).toEqual(["manifest.json", "b.pdf"]);
    for (const x of e) {
      expect(x).toMatchObject({ method: 0, time: 0, date: 33, external: 0 });
      expect(x.crc).toBe(crc32(x.data) >>> 0);
    }
    expect(e[1]!.data.toString()).toBe("%PDF-1.7 b");
  });

  it("refuses duplicate, absolute or backslashed names", () => {
    expect(() => writeZip([...files, files[1]!])).toThrow(/duplicate/);
    expect(() => writeZip([{ name: "/etc/x", data: Buffer.alloc(0) }])).toThrow(/bad entry name/);
    expect(() => writeZip([{ name: "a\\b", data: Buffer.alloc(0) }])).toThrow(/bad entry name/);
  });
});

describe("samples/", () => {
  it("has one zip per pack: every real-estate and collectible variant", async () => {
    const s = await listSamples();
    const names = s.map((x) => x.file);
    expect(names).toContain("cindermaw-clean.zip");
    expect(names).toContain("cindermaw-forged-slab.zip");
    expect(names).toContain("pebblewhisk-clean.zip");
    expect(names).toContain("property-tampered-owner.zip");
    const real = (await readdir(new URL("../../fixtures/packs/", import.meta.url))).length;
    const cards = (await readdir(new URL("../../fixtures/collectibles/cindermaw/", import.meta.url))).length + 1;
    expect(s).toHaveLength(real + cards);
  });

  it("each zip holds manifest.json first, then exactly the manifest's PDFs, at the top level", async () => {
    const zip = await zipPack("fixtures/collectibles/cindermaw/forged_slab");
    const e = entries(zip);
    const manifest = JSON.parse(e[0]!.data.toString("utf8")) as { files: { name: string }[] };
    expect(e[0]!.name).toBe("manifest.json");
    expect(e.slice(1).map((x) => x.name)).toEqual(manifest.files.map((f) => f.name).sort());
    expect(e.every((x) => !x.name.includes("/"))).toBe(true);
  });

  it("the committed zips and README are exactly what the build produces (fixtures:check)", async () => {
    const { zips, readme } = await buildSamples();
    for (const [name, bytes] of zips) expect((await readFile(new URL(name, SAMPLES))).equals(bytes), name).toBe(true);
    expect(await readFile(new URL("README.md", SAMPLES), "utf8")).toBe(readme);
  });

  it("the README lists every sample with the pipeline's real result", async () => {
    const { zips, readme } = await buildSamples();
    for (const name of zips.keys()) expect(readme).toContain(`\`${name}\``);
    expect(readme).toMatch(/cindermaw-forged-slab\.zip.*FAIL \(C03 failed\)/);
    expect(readme).toMatch(/cindermaw-clean\.zip.*PASS, tier 3/);
  });
});
