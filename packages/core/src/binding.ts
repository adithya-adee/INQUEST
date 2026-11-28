// Binding inputs and code (plan §3.6) and verdict aggregation (§3.3).
import { canonical } from "./canonical.js";
import { sha256 } from "./hash.js";
import type { CheckResult, Manifest, Overall } from "./schema.js";

const INPUTS = Buffer.from([0x02]);

/**
 * inputs_hash = SHA256(0x02 || canonical({manifest: manifest minus `files`,
 *                                          files: sorted [[name, doc_type, sha256]]}))
 * Interpretation of "manifest_without_hashes": the manifest with its `files`
 * array removed; files are listed separately, sorted by name.
 */
export function inputsHash(m: Manifest): Buffer {
  const { files, ...rest } = m;
  const fileRows = files
    .map((f) => [f.name, f.doc_type, f.sha256] as const)
    .sort((a, b) => Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8")));
  return sha256(INPUTS, canonical({ manifest: rest, files: fileRows }));
}

/** Bit (n-1) set = check Cn verified. */
export function checksBitmap(checks: CheckResult[]): number {
  let bm = 0;
  for (const c of checks) {
    if (c.status === "verified") bm |= 1 << (Number(c.id.slice(1)) - 1);
  }
  return bm >>> 0;
}

/** PASS if every required check verified; FAIL if any failed; else REVIEW. */
export function overallOf(checks: CheckResult[], unresolved: string[] = []): Overall {
  const req = checks.filter((c) => c.required);
  if (req.some((c) => c.status === "failed")) return "FAIL";
  if (req.every((c) => c.status === "verified") && unresolved.length === 0) return "PASS";
  return "REVIEW";
}

/** Weakest (highest number) tier among required checks. */
export function tierOf(checks: CheckResult[]): number {
  const req = checks.filter((c) => c.required);
  return req.length ? Math.max(...req.map((c) => c.tier)) : 4;
}
