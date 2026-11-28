import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_PATH_LEN, ProofFormatError, leafHash, nodeHash, parseProof, verifyAgainstRoot, verifyProof, type EvidenceProof } from "../src/proof.js";
import { realProof } from "./helpers.js";

interface Vector {
  leaves: number;
  pack_secret: string;
  records: { record_id: string; [k: string]: unknown }[];
  root: string;
  proofs: EvidenceProof[];
}

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const VECTORS = (JSON.parse(readFileSync(`${REPO}fixtures/vectors/merkle.json`, "utf8")) as { spec: string; vectors: Vector[] }).vectors;
const REPORT_PASS = JSON.parse(readFileSync(`${REPO}fixtures/report_pass.json`, "utf8")) as { evidence_root: string };

const clone = <T>(v: T): T => structuredClone(v);
const hexOf = (b: Uint8Array) => Buffer.from(b).toString("hex");
/** Flip the low bit of byte i of a hex string. */
const flipByte = (h: string, i: number): string => {
  const b = Buffer.from(h, "hex");
  b[i] = (b[i] as number) ^ 0x01;
  return b.toString("hex");
};
/** Change the character at position i of a string (one UTF-8 byte for ASCII). */
const flipChar = (s: string, i: number): string => s.slice(0, i) + String.fromCharCode(s.charCodeAt(i) ^ 0x01) + s.slice(i + 1);

/** Independent tree build from the spec, used only to cross-check the vector roots. */
function specRoot(records: Vector["records"], secretHex: string): string {
  const sorted = [...records].sort((a, b) => Buffer.compare(Buffer.from(a.record_id), Buffer.from(b.record_id)));
  let level = sorted.map((r) => leafHash(new Uint8Array(createHmac("sha256", Buffer.from(secretHex, "hex")).update(r.record_id, "utf8").digest()), r));
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? nodeHash(level[i]!, level[i + 1]!) : level[i]!);
    level = next;
  }
  return hexOf(level[0]!);
}

const allProofs = VECTORS.flatMap((v) => v.proofs.map((p) => ({ v, p, name: `${v.leaves} leaves / ${p.record.record_id}` })));

describe("shared vectors (fixtures/vectors/merkle.json)", () => {
  it("covers 1, 2, 3, 5 and 8 leaves with one proof per record", () => {
    expect(VECTORS.map((v) => v.leaves)).toEqual([1, 2, 3, 5, 8]);
    for (const v of VECTORS) expect(v.proofs).toHaveLength(v.leaves);
  });

  it.each(VECTORS.map((v) => [v.leaves, v] as const))("%i leaves: spec rebuild from records + pack_secret gives the vector root", (_n, v) => {
    expect(specRoot(v.records, v.pack_secret)).toBe(v.root);
  });

  it.each(VECTORS.map((v) => [v.leaves, v] as const))("%i leaves: salts are HMAC-SHA256(pack_secret, record_id)", (_n, v) => {
    for (const p of v.proofs) {
      expect(p.salt).toBe(createHmac("sha256", Buffer.from(v.pack_secret, "hex")).update(p.record.record_id, "utf8").digest("hex"));
    }
  });

  it.each(allProofs.map((x) => [x.name, x] as const))("%s verifies", (_n, { v, p }) => {
    const self = verifyProof(p);
    expect(self.ok).toBe(true);
    expect(self.computedLeaf).toBe(p.leaf);
    const r = verifyAgainstRoot(p, v.root);
    expect(r).toMatchObject({ ok: true, leafOk: true, computedRoot: v.root });
  });

  it("a proof does not verify against another vector's root", () => {
    const p = VECTORS[4]!.proofs[0]!;
    expect(verifyAgainstRoot(p, VECTORS[3]!.root).ok).toBe(false);
  });
});

describe("tamper resistance", () => {
  it.each(allProofs.map((x) => [x.name, x] as const))("%s: any single-byte change to the salt breaks it", (_n, { v, p }) => {
    for (let i = 0; i < 32; i++) {
      const t = clone(p);
      t.salt = flipByte(t.salt, i);
      expect(verifyAgainstRoot(t, v.root).ok).toBe(false);
    }
  });

  it.each(allProofs.map((x) => [x.name, x] as const))("%s: any single-byte change to any sibling breaks it", (_n, { v, p }) => {
    p.path.forEach((_s, k) => {
      for (let i = 0; i < 32; i++) {
        const t = clone(p);
        t.path[k]!.sibling = flipByte(t.path[k]!.sibling, i);
        const r = verifyAgainstRoot(t, v.root);
        expect(r.ok).toBe(false);
        expect(r.leafOk).toBe(true);
      }
    });
  });

  it.each(allProofs.map((x) => [x.name, x] as const))("%s: any single-byte change to the record breaks it", (_n, { v, p }) => {
    for (const key of Object.keys(p.record)) {
      const val = p.record[key];
      if (typeof val !== "string") continue;
      for (let i = 0; i < val.length; i++) {
        const t = clone(p);
        const changed = flipChar(val, i);
        t.record[key] = changed;
        if (key === "record_id" && !/^[FCN]:/.test(changed)) {
          expect(() => verifyAgainstRoot(t, v.root)).toThrow(ProofFormatError);
          continue;
        }
        expect(verifyAgainstRoot(t, v.root).ok).toBe(false);
      }
    }
  });

  it("adding or removing a record field breaks it", () => {
    const { v, p } = allProofs[5]!;
    const extra = clone(p);
    extra.record.extra = "x";
    expect(verifyAgainstRoot(extra, v.root).ok).toBe(false);
    const fewer = clone(p);
    delete fewer.record.status;
    expect(verifyAgainstRoot(fewer, v.root).ok).toBe(false);
  });

  it("record key order does not matter (RFC 8785)", () => {
    const { v, p } = allProofs[5]!;
    const t = clone(p);
    t.record = { status: p.record.status, record_id: p.record.record_id };
    expect(verifyAgainstRoot(t, v.root).ok).toBe(true);
  });

  it.each(allProofs.filter((x) => x.p.path.length > 0).map((x) => [x.name, x] as const))("%s: flipping any sibling side breaks it", (_n, { v, p }) => {
    p.path.forEach((_s, k) => {
      const t = clone(p);
      t.path[k]!.side = t.path[k]!.side === "left" ? "right" : "left";
      expect(verifyAgainstRoot(t, v.root).ok).toBe(false);
    });
  });

  it("dropping, adding or reordering path steps breaks it", () => {
    const v = VECTORS[4]!; // 8 leaves, depth 3
    const p = v.proofs[2]!;
    expect(p.path).toHaveLength(3);
    expect(verifyAgainstRoot({ ...p, path: p.path.slice(1) }, v.root).ok).toBe(false);
    expect(verifyAgainstRoot({ ...p, path: [...p.path, p.path[0]!] }, v.root).ok).toBe(false);
    expect(verifyAgainstRoot({ ...p, path: [p.path[1]!, p.path[0]!, p.path[2]!] }, v.root).ok).toBe(false);
  });

  it("a tampered leaf field is caught even when the path is genuine", () => {
    const { v, p } = allProofs[3]!;
    const t = clone(p);
    t.leaf = flipByte(t.leaf, 0);
    expect(verifyAgainstRoot(t, v.root)).toMatchObject({ ok: false, leafOk: false, computedRoot: v.root });
  });
});

describe("leaf/node domain separation", () => {
  it("leaf and node hashes of the same bytes differ (0x00 vs 0x01 prefix)", () => {
    const a = new Uint8Array(32).fill(1);
    const rec = { record_id: "C:C01" };
    expect(hexOf(leafHash(a, rec))).not.toBe(hexOf(nodeHash(a, new TextEncoder().encode(JSON.stringify(rec)))));
  });

  it("an internal node presented as a leaf fails, though its path reaches the root", () => {
    const v = VECTORS[4]!; // 8 leaves
    const p0 = v.proofs[0]!; // C:C01: siblings at levels 0, 1, 2
    const internal = hexOf(nodeHash(Buffer.from(p0.leaf, "hex"), Buffer.from(p0.path[0]!.sibling, "hex")));
    const forged: EvidenceProof = { ...p0, leaf: internal, path: p0.path.slice(1) };
    let h: Uint8Array = Buffer.from(internal, "hex");
    for (const s of forged.path) h = s.side === "left" ? nodeHash(Buffer.from(s.sibling, "hex"), h) : nodeHash(h, Buffer.from(s.sibling, "hex"));
    expect(hexOf(h)).toBe(v.root);
    const r = verifyAgainstRoot(forged, v.root);
    expect(r.computedRoot).not.toBe(v.root); // the record still hashes to the real leaf...
    expect(r.ok).toBe(false);
    // ...and no record can be offered for the node itself: the record + salt would have to
    // hash to `internal` under the 0x00 leaf tag.
    expect(r.leafOk).toBe(false);
  });

  it("a 2-leaf root cannot be passed off as a 1-leaf root of a record", () => {
    const v2 = VECTORS[1]!;
    const p = v2.proofs[0]!;
    expect(verifyAgainstRoot({ ...p, path: [] }, v2.root).ok).toBe(false);
  });
});

describe("input validation", () => {
  const { v, p } = allProofs[5]!;
  const bad = (mut: (t: Record<string, unknown>) => void) => {
    const t = clone(p) as unknown as Record<string, unknown>;
    mut(t);
    return t;
  };

  it.each([
    ["non-object proof", () => null],
    ["array proof", () => []],
    ["uppercase salt", () => bad((t) => (t.salt = (t.salt as string).toUpperCase()))],
    ["short salt", () => bad((t) => (t.salt = (t.salt as string).slice(2)))],
    ["long leaf", () => bad((t) => (t.leaf = `${t.leaf as string}00`))],
    ["non-hex leaf", () => bad((t) => (t.leaf = "zz" + (t.leaf as string).slice(2)))],
    ["path not an array", () => bad((t) => (t.path = {}))],
    ["63-char sibling", () => bad((t) => ((t.path as ProofStepLike[])[0]!.sibling = "a".repeat(63)))],
    ["side 'Left'", () => bad((t) => ((t.path as ProofStepLike[])[0]!.side = "Left"))],
    ["numeric side (index encoding)", () => bad((t) => ((t.path as ProofStepLike[])[0]!.side = 0))],
    ["extra key in a step", () => bad((t) => ((t.path as ProofStepLike[])[0]!.index = 1))],
    ["missing sibling", () => bad((t) => delete (t.path as ProofStepLike[])[0]!.sibling)],
    ["step is a string", () => bad((t) => ((t.path as unknown[])[0] = "aa"))],
    ["path too long", () => bad((t) => (t.path = Array.from({ length: MAX_PATH_LEN + 1 }, () => ({ sibling: "a".repeat(64), side: "left" }))))],
    ["record not an object", () => bad((t) => (t.record = "C:C02"))],
    ["record without record_id", () => bad((t) => delete (t.record as Record<string, unknown>).record_id)],
    ["record_id with unknown prefix", () => bad((t) => ((t.record as Record<string, unknown>).record_id = "X:C02"))],
    ["float in record", () => bad((t) => ((t.record as Record<string, unknown>).tier = 1.5))],
    ["unsafe integer in record", () => bad((t) => ((t.record as Record<string, unknown>).value = 2 ** 53))],
    ["NaN in record", () => bad((t) => ((t.record as Record<string, unknown>).value = Number.NaN))],
    ["undefined in record", () => bad((t) => ((t.record as Record<string, unknown>).value = undefined))],
    ["bigint in record", () => bad((t) => ((t.record as Record<string, unknown>).value = 1n))],
    ["top-level record_id disagrees", () => bad((t) => (t.record_id = "C:C99"))],
    ["bad root field", () => bad((t) => (t.root = "00"))],
  ])("rejects %s", (_n, make) => {
    expect(() => verifyAgainstRoot(make(), v.root)).toThrow(ProofFormatError);
  });

  it("rejects a malformed expected root", () => {
    expect(() => verifyAgainstRoot(p, v.root.toUpperCase())).toThrow(ProofFormatError);
    expect(() => verifyAgainstRoot(p, v.root.slice(1))).toThrow(ProofFormatError);
  });

  it("verifyProof needs the proof's own root; verifyAgainstRoot does not", () => {
    const noRoot: Partial<EvidenceProof> = { ...p };
    delete noRoot.root;
    expect(() => verifyProof(noRoot)).toThrow(/no root/);
    expect(verifyAgainstRoot(noRoot, v.root).ok).toBe(true);
  });

  it("verifyProof fails when the proof's own root is wrong", () => {
    expect(verifyProof({ ...p, root: "00".repeat(32) }).ok).toBe(false);
  });

  it("parseProof keeps exactly the validated fields", () => {
    const parsed = parseProof({ ...p, pack_id: "pk_x", record_id: p.record.record_id });
    expect(Object.keys(parsed).sort()).toEqual(["leaf", "pack_id", "path", "record", "record_id", "root", "salt"]);
  });
});

type ProofStepLike = Record<string, unknown>;

describe("real proof from the evidence service (clean fixture pack)", () => {
  it("C:C02 proof built by packages/core verifies against report_pass.json's evidence_root", async () => {
    const { proof, root } = await realProof("C:C02");
    expect(root).toBe(REPORT_PASS.evidence_root);
    expect(proof.record.record_id).toBe("C:C02");
    expect(proof.path.length).toBeGreaterThan(0);
    const r = verifyAgainstRoot(proof, REPORT_PASS.evidence_root);
    expect(r).toMatchObject({ ok: true, leafOk: true, computedRoot: REPORT_PASS.evidence_root });
  });

  it("every record of the clean pack verifies", async () => {
    const ids = await realProof("C:C02").then((x) => x.recordIds);
    expect(ids.length).toBeGreaterThan(10);
    for (const id of ids) {
      const { proof } = await realProof(id);
      expect(verifyAgainstRoot(proof, REPORT_PASS.evidence_root).ok).toBe(true);
    }
  });

  it("changing the C02 status to failed breaks it", async () => {
    const { proof } = await realProof("C:C02");
    const t = clone(proof);
    t.record.status = "failed";
    expect(verifyAgainstRoot(t, REPORT_PASS.evidence_root).ok).toBe(false);
  });
});
