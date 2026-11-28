// Writes fixtures/report.schema.json and fixtures/vectors/merkle.json.
// Adii's TS verifier and the Rust side must agree with these vectors.
import { writeFileSync, mkdirSync } from "node:fs";
import { z } from "zod";
import { Report, buildTree, proofFor, hex, type EvidenceRecord } from "../src/index.js";

const root = new URL("../../../fixtures/", import.meta.url);
mkdirSync(new URL("vectors/", root), { recursive: true });

writeFileSync(new URL("report.schema.json", root), JSON.stringify(z.toJSONSchema(Report), null, 2));

const secret = Buffer.alloc(32, 7);
const vectors = [1, 2, 3, 5, 8].map((n) => {
  const records: EvidenceRecord[] = Array.from({ length: n }, (_, i) => ({
    record_id: `C:C0${i + 1}`,
    status: "verified",
  }));
  const t = buildTree(records, secret);
  return {
    leaves: n,
    pack_secret: secret.toString("hex"),
    records,
    root: hex(t.root),
    proofs: t.records.map((r) => proofFor(t, r.record_id)),
  };
});
writeFileSync(new URL("vectors/merkle.json", root), JSON.stringify({ spec: "inquest-merkle-v1", vectors }, null, 2));
console.log("fixtures written");
