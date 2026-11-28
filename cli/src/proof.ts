// Independent auditor verifier for evidence proofs (plan §3.5). Deliberately does
// not import packages/core: an auditor must not have to trust the server's code.
//   leaf = SHA256(0x00 || salt || canonical(record))     canonical = RFC 8785, UTF-8
//   node = SHA256(0x01 || left || right)
//   path step {sibling, side}: side = where the SIBLING sits.
//     side "left"  -> h = node(sibling, h)
//     side "right" -> h = node(h, sibling)
//   A promoted (odd) node contributes no step.
import { createHash } from "node:crypto";
import canonicalizeLib from "canonicalize";

const canonicalize = canonicalizeLib as unknown as (v: unknown) => string | undefined;

export const HASH_HEX_RE = /^[0-9a-f]{64}$/;
export const RECORD_ID_RE = /^[FCN]:.+$/s;
/** 64 levels covers 2^64 leaves; anything longer is not a real proof. */
export const MAX_PATH_LEN = 64;

const LEAF_TAG = Uint8Array.of(0x00);
const NODE_TAG = Uint8Array.of(0x01);

export type Side = "left" | "right";
export interface ProofStep {
  sibling: string;
  side: Side;
}
export interface EvidenceProof {
  record: { record_id: string; [k: string]: unknown };
  salt: string;
  leaf: string;
  path: ProofStep[];
  root?: string | undefined;
  record_id?: string | undefined;
  pack_id?: string | undefined;
}

export interface VerifyResult {
  /** Record + salt hash to the claimed leaf and the path reaches the expected root. */
  ok: boolean;
  leafOk: boolean;
  computedLeaf: string;
  computedRoot: string;
}

export class ProofFormatError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "ProofFormatError";
  }
}

const fail = (msg: string): never => {
  throw new ProofFormatError(msg);
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

function hash32(v: unknown, what: string): string {
  if (typeof v !== "string" || !HASH_HEX_RE.test(v)) fail(`${what} must be 64 lowercase hex chars`);
  return v as string;
}

/** JSON values only, integers only (no floats, NaN, Infinity, bigint, undefined). */
function assertJsonIntegersOnly(v: unknown, path: string): void {
  if (v === null || typeof v === "string" || typeof v === "boolean") return;
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) fail(`${path}: non-integer or unsafe number ${v}`);
    return;
  }
  if (Array.isArray(v)) {
    v.forEach((x, i) => assertJsonIntegersOnly(x, `${path}[${i}]`));
    return;
  }
  if (isPlainObject(v)) {
    for (const [k, x] of Object.entries(v)) assertJsonIntegersOnly(x, `${path}.${k}`);
    return;
  }
  fail(`${path}: not a JSON value (${typeof v})`);
}

/** Strictly validate an untrusted proof (e.g. an API response body). */
export function parseProof(input: unknown): EvidenceProof {
  if (!isPlainObject(input)) return fail("proof must be a JSON object");
  const { record, salt, leaf, path, root, record_id, pack_id } = input;

  if (!isPlainObject(record)) return fail("record must be a JSON object");
  const rid = record.record_id;
  if (typeof rid !== "string" || !RECORD_ID_RE.test(rid)) fail("record.record_id must be F:<name>, C:<id> or N:<field>");
  assertJsonIntegersOnly(record, "record");

  if (record_id !== undefined && record_id !== rid) fail(`record_id ${JSON.stringify(record_id)} != record.record_id ${JSON.stringify(rid)}`);
  if (pack_id !== undefined && typeof pack_id !== "string") fail("pack_id must be a string");

  if (!Array.isArray(path)) return fail("path must be an array");
  if (path.length > MAX_PATH_LEN) fail(`path longer than ${MAX_PATH_LEN}`);
  const steps: ProofStep[] = path.map((s: unknown, i) => {
    if (!isPlainObject(s)) return fail(`path[${i}] must be an object`);
    const keys = Object.keys(s).sort();
    if (keys.length !== 2 || keys[0] !== "sibling" || keys[1] !== "side") fail(`path[${i}] must have exactly {sibling, side}`);
    if (s.side !== "left" && s.side !== "right") fail(`path[${i}].side must be "left" or "right"`);
    return { sibling: hash32(s.sibling, `path[${i}].sibling`), side: s.side as Side };
  });

  return {
    record: record as EvidenceProof["record"],
    salt: hash32(salt, "salt"),
    leaf: hash32(leaf, "leaf"),
    path: steps,
    root: root === undefined ? undefined : hash32(root, "root"),
    record_id: rid as string,
    pack_id: pack_id as string | undefined,
  };
}

function sha256(...parts: Uint8Array[]): Uint8Array {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
}

const fromHex = (h: string): Uint8Array => new Uint8Array(Buffer.from(h, "hex"));
const toHex = (b: Uint8Array): string => Buffer.from(b).toString("hex");

export function canonicalBytes(record: unknown): Uint8Array {
  assertJsonIntegersOnly(record, "record");
  const s = canonicalize(record);
  if (s === undefined) return fail("record not serialisable");
  return new TextEncoder().encode(s);
}

export const leafHash = (salt: Uint8Array, record: unknown): Uint8Array => sha256(LEAF_TAG, salt, canonicalBytes(record));
export const nodeHash = (left: Uint8Array, right: Uint8Array): Uint8Array => sha256(NODE_TAG, left, right);

function walk(p: EvidenceProof): { computedLeaf: string; computedRoot: string; leafOk: boolean } {
  const leaf = leafHash(fromHex(p.salt), p.record);
  let h = leaf;
  for (const step of p.path) {
    const sib = fromHex(step.sibling);
    h = step.side === "left" ? nodeHash(sib, h) : nodeHash(h, sib);
  }
  const computedLeaf = toHex(leaf);
  return { computedLeaf, computedRoot: toHex(h), leafOk: computedLeaf === p.leaf };
}

/**
 * Self-consistency check: the proof's record + salt hash to its leaf and the path
 * reaches the proof's own `root`. Not sufficient alone: compare with the on-chain
 * root via verifyAgainstRoot. Throws ProofFormatError on malformed input.
 */
export function verifyProof(proof: unknown): VerifyResult {
  const p = parseProof(proof);
  if (p.root === undefined) fail("proof has no root; use verifyAgainstRoot");
  const w = walk(p);
  return { ok: w.leafOk && w.computedRoot === p.root, ...w };
}

/** Recompute the root and compare it with a trusted root (e.g. the attested evidence_root). */
export function verifyAgainstRoot(proof: unknown, rootHex: string): VerifyResult {
  const p = parseProof(proof);
  const expected = hash32(rootHex, "expected root");
  const w = walk(p);
  return { ok: w.leafOk && w.computedRoot === expected, ...w };
}
