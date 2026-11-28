// inquest replay (plan §3.6, Level 1 of the trust ladder): re-run the pipeline locally
// on the auditor's copy of the pack with the sponsor's pack_secret, and compare with
// what was attested. pack_id is per-upload and deliberately not compared.
import { runPipeline } from "../pipeline.js";
import { loadPackDir } from "../ingest.js";
import type { GitProbe } from "../config.js";
import type { AttestationSource } from "./source.js";

export type ReplayField =
  | "asset_id" | "inputs_hash" | "evidence_root" | "overall" | "tier" | "nav_total_minor" | "code_hash" | "expiry";

export interface FieldResult {
  field: ReplayField;
  attested: string;
  local: string;
  match: boolean;
  note?: string;
}

export interface ReplayResult {
  asset_id: string;
  source: string;
  fields: FieldResult[];
  ok: boolean;
  /** Attestation expiry (unix seconds, decimal) when the source reports one; checked as the "expiry" field. */
  expires_at?: string;
  /** Set when the attested code is not what is checked out. Never run automatically. */
  checkout?: string;
}

export interface ReplayInput {
  packDir: string;
  secret: Buffer;
  assetId: string;
  source: AttestationSource;
  git: GitProbe;
  /** Current unix time in seconds; injectable for tests. Defaults to the wall clock. */
  now?: bigint;
}

export async function replay(i: ReplayInput): Promise<ReplayResult> {
  const att = await i.source.fetch(i.assetId);
  const pack = await loadPackDir(i.packDir);
  const head = i.git.head();
  const dirty = i.git.dirty();

  // code_hash isn't part of inputs_hash or evidence_root, so the value used here
  // does not affect the compared fields; HEAD when known keeps the report honest.
  const local = runPipeline(pack, { packId: "replay", packSecret: i.secret, codeHash: head ?? att.code_hash }).report;

  const fields: FieldResult[] = [];
  const add = (field: ReplayField, attested: string, localV: string, match = attested === localV, note?: string) =>
    fields.push({ field, attested, local: localV, match, ...(note ? { note } : {}) });

  const assetOk = att.asset_id === i.assetId && pack.manifest.asset_id === i.assetId;
  add("asset_id", att.asset_id, pack.manifest.asset_id, assetOk,
    assetOk ? undefined : `requested ${i.assetId}; attestation and pack must both be for it`);
  add("inputs_hash", att.inputs_hash, local.inputs_hash);
  add("evidence_root", att.evidence_root, local.evidence_root);
  add("overall", att.overall, local.overall);
  add("tier", String(att.tier), String(local.tier));
  add("nav_total_minor", att.nav_total_minor.toString(), String(local.nav.total_minor),
    att.nav_total_minor === BigInt(local.nav.total_minor));

  let checkout: string | undefined;
  if (head === null || dirty === null) {
    add("code_hash", att.code_hash, "unknown", false, "cannot read git HEAD/status; run replay inside a clone of the INQUEST repo");
  } else if (!head.startsWith(att.code_hash)) {
    checkout = `git checkout ${att.code_hash} && pnpm install`;
    add("code_hash", att.code_hash, head, false, "local code is not the attested code");
  } else if (dirty.length) {
    add("code_hash", att.code_hash, `${head} (+ uncommitted changes)`, false,
      `uncommitted changes to report-producing code: ${dirty.map((l) => l.slice(3)).join(", ")}; commit or stash them`);
  } else {
    add("code_hash", att.code_hash, head, true);
  }

  // An expired attestation is rejected by the gate (Expired), so replay must not
  // report it as a match. 0 means "never expires" in SAS; the gate rejects it too.
  if (att.expires_at !== undefined) {
    const now = i.now ?? BigInt(Math.floor(Date.now() / 1000));
    const live = att.expires_at !== 0n && now <= att.expires_at;
    add("expiry", att.expires_at.toString(), `now ${now}`, live,
      live ? undefined : "attestation has expired; the gate rejects it (Expired)");
  }

  return {
    asset_id: i.assetId, source: i.source.description, fields, ok: fields.every((f) => f.match),
    ...(att.expires_at !== undefined ? { expires_at: att.expires_at.toString() } : {}),
    ...(checkout ? { checkout } : {}),
  };
}
