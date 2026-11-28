// Pack -> report. Same pack + same pack_secret + same code_hash => byte-identical report.
import {
  Report, EXPIRY_SECS, assetHash, buildTree, checksBitmap, hex, inputsHash, overallOf, tierOf,
  type EvidenceRecord, type MerkleTree,
} from "@inquest/core";
import type { Pack } from "./ingest.js";
import { runChecks } from "./checks.js";
import { withC08 } from "./c08.js";
import { computeNav } from "./nav.js";

export interface RunResult { report: Report; tree: MerkleTree }

export function evidenceRecords(pack: Pack, checks: ReturnType<typeof runChecks>, nav: ReturnType<typeof computeNav>): EvidenceRecord[] {
  return [
    ...pack.files.map((f) => ({ record_id: `F:${f.name}`, doc_type: f.doc_type, sha256: f.actual_sha256 ?? "missing" })),
    ...checks.map((c) => ({ record_id: `C:${c.id}`, status: c.status, tier: c.tier, detail: c.detail })),
    ...Object.entries(nav.inputs).map(([k, v]) => ({ record_id: `N:${k}`, value: v.value, verified: v.verified })),
  ];
}

export function runPipeline(pack: Pack, opts: { packId: string; packSecret: Buffer; codeHash: string }): RunResult {
  const checks = withC08(runChecks(pack), pack);
  const nav = computeNav(pack, checks);
  const tree = buildTree(evidenceRecords(pack, checks, nav), opts.packSecret);
  const report = Report.parse({
    schema_version: "inquest-report-v1",
    asset_id: pack.manifest.asset_id,
    asset_hash: hex(assetHash(pack.manifest.asset_id)),
    pack_id: opts.packId,
    overall: overallOf(checks, nav.unresolved),
    tier: tierOf(checks),
    checks_bitmap: checksBitmap(checks),
    checks,
    nav: nav.nav,
    as_of: pack.manifest.as_of,
    expires_at: pack.manifest.as_of + EXPIRY_SECS,
    method_version: "nav-v0.1",
    evidence_root: hex(tree.root),
    inputs_hash: hex(inputsHash(pack.manifest)),
    code_hash: opts.codeHash,
    unresolved: nav.unresolved,
  });
  return { report, tree };
}
