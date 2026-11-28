// Browser-side Merkle proof check, so the auditor screen verifies the server's proof instead of
// trusting it. Same algorithm as verifyProof in @inquest/core (plan §3.5):
//   leaf = SHA256(0x00 || salt || canonical(record))
//   node = SHA256(0x01 || left || right)
// Canonical JSON comes from @inquest/core (RFC 8785 via canonicalize); hashing is WebCrypto.
import { canonicalString } from "@inquest/core/canonical";

export interface ProofInput {
  record: { record_id: string; [k: string]: unknown };
  salt: string;
  leaf: string;
  path: { sibling: string; side: "left" | "right" }[];
  root: string;
}

export interface WalkStep {
  sibling: string;
  side: "left" | "right";
  /** Hash after combining with this sibling. */
  hash: string;
}

export interface Walk {
  leaf: string;
  /** Recomputed leaf equals the leaf the server sent. */
  leafMatches: boolean;
  steps: WalkStep[];
  root: string;
}

const fromHex = (h: string): Uint8Array => {
  if (!/^(?:[0-9a-f]{2})*$/i.test(h)) throw new Error(`not hex: ${h.slice(0, 16)}…`);
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};

const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    buf.set(p, o);
    o += p.length;
  }
  return new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
}

const LEAF = Uint8Array.of(0x00);
const NODE = Uint8Array.of(0x01);

/** Recompute the leaf from record + salt, then each node up the path, to the root. */
export async function walkProof(p: ProofInput): Promise<Walk> {
  let h = await sha256(LEAF, fromHex(p.salt), new TextEncoder().encode(canonicalString(p.record)));
  const leaf = toHex(h);
  const steps: WalkStep[] = [];
  for (const step of p.path) {
    const sib = fromHex(step.sibling);
    h = step.side === "left" ? await sha256(NODE, sib, h) : await sha256(NODE, h, sib);
    steps.push({ sibling: step.sibling, side: step.side, hash: toHex(h) });
  }
  return { leaf, leafMatches: leaf === p.leaf.toLowerCase(), steps, root: toHex(h) };
}

/** verifyProof's verdict: the walk reproduces the server's leaf and reaches the expected root. */
export function walkReaches(w: Walk, expectedRootHex: string): boolean {
  return w.leafMatches && w.root === expectedRootHex.toLowerCase();
}
