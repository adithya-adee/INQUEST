import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ZIP_LIMITS, UnzipError, safeUnzip, type ZipLimits } from "@/lib/server/unzip";
import { MANIFEST, PDF, zip } from "./zipkit";

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof UnzipError) return `${e.code}: ${e.message}`;
    throw e;
  }
  return "no error";
};
const small: ZipLimits = { maxZipBytes: 4096, maxEntries: 4, maxFileBytes: 1000, maxTotalBytes: 1500 };

describe("safeUnzip: valid packs", () => {
  it("returns manifest.json and the PDFs from a committed sample, byte for byte", () => {
    const { files } = safeUnzip(readFileSync(new URL("../../samples/cindermaw-clean.zip", import.meta.url)));
    const manifest = JSON.parse(Buffer.from(files.get("manifest.json")!).toString("utf8")) as { files: { name: string }[] };
    expect([...files.keys()].sort()).toEqual(["manifest.json", ...manifest.files.map((f) => f.name)].sort());
    const cert = readFileSync(new URL("../../fixtures/collectibles/cindermaw/clean/grading_certificate.pdf", import.meta.url));
    expect(Buffer.from(files.get("grading_certificate.pdf")!).equals(cert)).toBe(true);
  });

  it("inflates deflated entries and accepts upper-case .PDF", () => {
    const { files } = safeUnzip(zip([{ ...MANIFEST, deflate: true }, { name: "A.PDF", data: "%PDF x".repeat(50), deflate: true }]));
    expect(Buffer.from(files.get("A.PDF")!).toString()).toBe("%PDF x".repeat(50));
  });
});

describe("safeUnzip: rejections, each with a fix", () => {
  it("not a zip", () => {
    expect(code(() => safeUnzip(Buffer.from("this is a text file, not a zip at all")))).toMatch(/^not_zip: That file isn't a zip we can open/);
    expect(code(() => safeUnzip(Buffer.alloc(0)))).toMatch(/^not_zip/);
  });

  it("an upload over the zip size limit", () => {
    expect(code(() => safeUnzip(Buffer.alloc(small.maxZipBytes + 1), small))).toMatch(/^too_large: That zip is 0\.0 MB\. Packs can be up to/);
    expect(code(() => safeUnzip(Buffer.alloc(ZIP_LIMITS.maxZipBytes + 1)))).toMatch(/^too_large: That zip is 20\.0 MB/);
  });

  it.each([
    ["../title.pdf"],
    ["..\\title.pdf"],
    ["/etc/title.pdf"],
    ["\\\\server\\title.pdf"],
    ["C:title.pdf"],
    ["c:/Windows/title.pdf"],
    ["pack/../../title.pdf"],
  ])("path traversal: %s", (name) => {
    expect(code(() => safeUnzip(zip([MANIFEST, PDF(name)])))).toMatch(/^traversal: The zip contains a path that leaves the pack/);
  });

  it("a symlink entry", () => {
    expect(code(() => safeUnzip(zip([MANIFEST, { ...PDF("title.pdf", "/etc/passwd"), unixMode: 0o120777 }])))).toMatch(
      /^symlink: The zip contains a link \(title\.pdf\)/,
    );
    // An ordinary Unix file mode is fine.
    expect(safeUnzip(zip([MANIFEST, { ...PDF(), unixMode: 0o100644 }])).files.has("title.pdf")).toBe(true);
  });

  it("entries inside a folder, including a folder entry itself", () => {
    expect(code(() => safeUnzip(zip([{ ...MANIFEST, name: "pack/manifest.json" }, PDF("pack/title.pdf")])))).toMatch(
      /^folder: Put manifest.json and the PDFs at the top of the zip, not inside a folder \(pack\/manifest\.json\)/,
    );
    expect(code(() => safeUnzip(zip([{ name: "pack/", data: "" }, MANIFEST])))).toMatch(/^folder/);
  });

  it("files other than manifest.json and PDFs", () => {
    expect(code(() => safeUnzip(zip([MANIFEST, PDF(), { name: "notes.txt", data: "hi" }])))).toMatch(
      /^file_type: Only manifest\.json and PDF files can be in a pack \(found notes\.txt\)/,
    );
    expect(code(() => safeUnzip(zip([MANIFEST, { name: "title.pdf.exe", data: "MZ" }])))).toMatch(/^file_type/);
  });

  it("more than 20 entries", () => {
    const many = [MANIFEST, ...Array.from({ length: 20 }, (_, i) => PDF(`d${i}.pdf`))];
    expect(code(() => safeUnzip(zip(many)))).toMatch(/^too_many: That zip has 21 files\. A pack has manifest\.json and at most 19 PDFs\./);
    expect(safeUnzip(zip(many.slice(0, 20))).files.size).toBe(20);
  });

  it("a file over 10 MB, by its declared size", () => {
    expect(code(() => safeUnzip(zip([MANIFEST, { ...PDF("appraisal.pdf"), declaredSize: 12 * 1024 * 1024 }])))).toMatch(
      /^file_too_large: appraisal\.pdf is 12\.0 MB\. Each file can be up to 10\.0 MB\./,
    );
  });

  it("more than the total unzipped, by declared sizes", () => {
    const parts = [MANIFEST, { ...PDF("a.pdf"), declaredSize: 9 * 1024 * 1024 }, { ...PDF("b.pdf"), declaredSize: 9 * 1024 * 1024 }, { ...PDF("c.pdf"), declaredSize: 9 * 1024 * 1024 }];
    expect(code(() => safeUnzip(zip(parts)))).toMatch(/^too_big_unzipped: That zip unpacks to more than 20\.0 MB/);
  });

  it("a zip bomb whose headers lie: inflation stops at the limit", () => {
    // 2 MB of zeros deflates to ~2 KB; the header claims 10 bytes.
    const bomb = zip([MANIFEST, { name: "bomb.pdf", data: Buffer.alloc(2 * 1024 * 1024), deflate: true, declaredSize: 10 }]);
    expect(bomb.length).toBeLessThan(small.maxZipBytes);
    expect(code(() => safeUnzip(bomb, small))).toMatch(/^file_too_large: bomb\.pdf unpacks to more than/);
    // Each file under the per-file limit, but the second (whose header lies) pushes the real total over.
    const spread = zip([
      MANIFEST,
      { name: "a.pdf", data: Buffer.alloc(900), deflate: true },
      { name: "b.pdf", data: Buffer.alloc(900), deflate: true, declaredSize: 1 },
    ]);
    expect(code(() => safeUnzip(spread, small))).toMatch(/^too_big_unzipped/);
  });

  it("a header whose size or CRC doesn't match the data is damaged", () => {
    expect(code(() => safeUnzip(zip([MANIFEST, { ...PDF(), declaredSize: 3 }])))).toMatch(/^not_zip: .*title\.pdf is damaged/);
    expect(code(() => safeUnzip(zip([MANIFEST, { ...PDF(), crc: 1 }])))).toMatch(/^not_zip: .*title\.pdf is damaged/);
  });

  it("missing manifest.json", () => {
    expect(code(() => safeUnzip(zip([PDF()])))).toMatch(/^no_manifest: The zip has no manifest\.json\. Add it at the top level next to the PDFs\./);
  });

  it("duplicate names", () => {
    expect(code(() => safeUnzip(zip([MANIFEST, PDF(), PDF()])))).toMatch(/^not_zip: .*title\.pdf appears twice/);
  });
});
