// Evidence root (plan §3.5).
//   leaf = SHA256(0x00 || salt || canonical(record))
//   node = SHA256(0x01 || left || right)
//   leaves sorted by record_id (UTF-8 byte order); odd node promoted unchanged.
import { canonical } from "./canonical.js";
import { recordSalt, sha256, hex } from "./hash.js";

const LEAF = Buffer.from([0x00]);
const NODE = Buffer.from([0x01]);

export interface EvidenceRecord {
  record_id: string; // F:<name> | C:<id> | N:<field>
  [k: string]: unknown;
}

export interface ProofStep {
  sibling: string; // hex
  side: "left" | "right"; // where the sibling sits
}

export interface MerkleProof {
  record: EvidenceRecord;
  salt: string; // hex
  leaf: string; // hex
  path: ProofStep[];
  root: string; // hex
}

export const leafHash = (salt: Buffer, record: EvidenceRecord): Buffer =>
  sha256(LEAF, salt, canonical(record));

export const nodeHash = (l: Buffer, r: Buffer): Buffer => sha256(NODE, l, r);

const byRecordId = (a: EvidenceRecord, b: EvidenceRecord) =>
  Buffer.compare(Buffer.from(a.record_id, "utf8"), Buffer.from(b.record_id, "utf8"));

export interface MerkleTree {
  root: Buffer;
  records: EvidenceRecord[]; // sorted
  salts: Buffer[];
  levels: Buffer[][]; // levels[0] = leaves
}

export function buildTree(records: EvidenceRecord[], packSecret: Buffer): MerkleTree {
  if (records.length === 0) throw new Error("merkle: no records");
  const ids = new Set<string>();
  for (const r of records) {
    if (ids.has(r.record_id)) throw new Error(`merkle: duplicate record_id ${r.record_id}`);
    ids.add(r.record_id);
  }
  const sorted = [...records].sort(byRecordId);
  const salts = sorted.map((r) => recordSalt(packSecret, r.record_id));
  const levels: Buffer[][] = [sorted.map((r, i) => leafHash(salts[i], r))];
  while (levels[levels.length - 1].length > 1) {
    const cur = levels[levels.length - 1];
    const next: Buffer[] = [];
    for (let i = 0; i < cur.length; i += 2) {
      next.push(i + 1 < cur.length ? nodeHash(cur[i], cur[i + 1]) : cur[i]);
    }
    levels.push(next);
  }
  return { root: levels[levels.length - 1][0], records: sorted, salts, levels };
}

export function proofFor(tree: MerkleTree, recordId: string): MerkleProof {
  let idx = tree.records.findIndex((r) => r.record_id === recordId);
  if (idx < 0) throw new Error(`merkle: unknown record ${recordId}`);
  const path: ProofStep[] = [];
  const leaf = tree.levels[0][idx];
  for (let lvl = 0; lvl < tree.levels.length - 1; lvl++) {
    const nodes = tree.levels[lvl];
    const isRight = idx % 2 === 1;
    const sibIdx = isRight ? idx - 1 : idx + 1;
    if (sibIdx < nodes.length) {
      path.push({ sibling: hex(nodes[sibIdx]), side: isRight ? "left" : "right" });
    } // else: promoted, no step
    idx = Math.floor(idx / 2);
  }
  return {
    record: tree.records[tree.records.findIndex((r) => r.record_id === recordId)],
    salt: hex(tree.salts[tree.records.findIndex((r) => r.record_id === recordId)]),
    leaf: hex(leaf),
    path,
    root: hex(tree.root),
  };
}

/** Auditor check: recompute leaf from record + salt, walk the path, compare root. */
export function verifyProof(proof: MerkleProof, expectedRootHex: string): boolean {
  let h = leafHash(Buffer.from(proof.salt, "hex"), proof.record);
  if (hex(h) !== proof.leaf) return false;
  for (const step of proof.path) {
    const sib = Buffer.from(step.sibling, "hex");
    h = step.side === "left" ? nodeHash(sib, h) : nodeHash(h, sib);
  }
  return hex(h) === expectedRootHex.toLowerCase();
}
