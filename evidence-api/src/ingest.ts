import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Manifest, sha256, hex, type Manifest as M } from "@inquest/core";
import { extractFields } from "./pdf.js";
import { defaultTrustList, verifyPdfSignatures, type SignatureResult, type TrustList } from "./pdfsig.js";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export interface PackFile {
  name: string;
  doc_type: M["files"][number]["doc_type"];
  expected_sha256: string;
  actual_sha256: string | null; // null = missing
  fields: Record<string, string>;
  extract_error?: string;
  /** C08: every PDF signature in the file, verified at manifest.as_of. Absent if the file is missing. */
  signatures?: SignatureResult[];
}

export interface Pack {
  manifest: M;
  files: PackFile[];
}

export class ManifestError extends Error {}

export function parseManifest(raw: unknown): M {
  const r = Manifest.safeParse(raw);
  if (!r.success) throw new ManifestError(r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const names = new Set<string>();
  for (const f of r.data.files) {
    if (names.has(f.name)) throw new ManifestError(`duplicate file name ${f.name}`);
    names.add(f.name);
  }
  return r.data;
}

/** Hash every file and extract fields. Bytes provided by caller (disk or upload). */
export async function ingest(
  manifest: M, getBytes: (name: string) => Promise<Uint8Array | null>, trust: TrustList = defaultTrustList(),
): Promise<Pack> {
  const files: PackFile[] = [];
  for (const f of manifest.files) {
    const bytes = await getBytes(f.name);
    const pf: PackFile = {
      name: f.name, doc_type: f.doc_type, expected_sha256: f.sha256,
      actual_sha256: bytes ? hex(sha256(bytes)) : null, fields: {},
    };
    if (bytes) {
      try { pf.fields = await extractFields(bytes); }
      catch (e) { pf.extract_error = (e as Error).message; }
      pf.signatures = verifyPdfSignatures(bytes, trust, manifest.as_of);
    }
    files.push(pf);
  }
  return { manifest, files };
}

export async function loadPackDir(dir: string, trust?: TrustList): Promise<Pack> {
  const manifest = parseManifest(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")));
  return ingest(manifest, async (name) => {
    try { return new Uint8Array(await readFile(join(dir, name))); } catch { return null; }
  }, trust);
}
