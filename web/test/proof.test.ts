import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { buildTree, proofFor, verifyProof, type EvidenceRecord } from "@inquest/core";
import { walkProof, walkReaches } from "@/lib/shared/proof";

const SECRET = Buffer.alloc(32, 7);

const records = (n: number): EvidenceRecord[] =>
  Array.from({ length: n }, (_, i) => ({ record_id: `C:C${String(i).padStart(2, "0")}`, status: "verified", tier: 3, detail: `check ${i}` }));

describe("browser proof walk matches core verifyProof", () => {
  it("agrees for every record of trees of 1..12 leaves (odd nodes promoted)", async () => {
    for (let n = 1; n <= 12; n++) {
      const tree = buildTree(records(n), SECRET);
      for (const r of tree.records) {
        const proof = proofFor(tree, r.record_id);
        const walk = await walkProof(proof);
        expect(walk.leaf).toBe(proof.leaf);
        expect(walk.root).toBe(proof.root);
        expect(walkReaches(walk, proof.root)).toBe(verifyProof(proof, proof.root));
        expect(walkReaches(walk, proof.root)).toBe(true);
      }
    }
  });

  it("fails like verifyProof for a tampered record, salt, sibling or root (property)", async () => {
    const tree = buildTree(records(7), SECRET);
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 6 }), fc.constantFrom("record", "salt", "sibling", "root"), async (i, what) => {
        const p = structuredClone(proofFor(tree, tree.records[i]!.record_id));
        let root = p.root;
        if (what === "record") p.record = { ...p.record, status: "failed" };
        if (what === "salt") p.salt = p.salt.replace(/^./, (c) => (c === "0" ? "1" : "0"));
        if (what === "sibling" && p.path[0]) p.path[0].sibling = p.path[0].sibling.replace(/^./, (c) => (c === "0" ? "1" : "0"));
        if (what === "root") root = root.replace(/^./, (c) => (c === "0" ? "1" : "0"));
        const walk = await walkProof(p);
        expect(walkReaches(walk, root)).toBe(verifyProof(p, root));
        expect(walkReaches(walk, root)).toBe(false);
      }),
      { numRuns: 60 },
    );
  });
});
