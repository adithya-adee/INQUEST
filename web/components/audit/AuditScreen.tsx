"use client";

// Check a record: fetch its Merkle proof, recompute every hash in this browser, and build the
// path upward to the root, which then locks against the root on Solana (the screen's one
// motion moment). Replay pack: the server re-runs the pipeline and compares field by field.
import { useRef, useState } from "react";
import type { ChainMode } from "@/lib/shared/chain-types";
import { walkProof, type ProofInput, type Walk } from "@/lib/shared/proof";
import { BlockedIcon, CheckIcon } from "../icons";
import { Simulated } from "../Simulated";
import s from "./AuditScreen.module.css";

export interface RecordGroup {
  label: string;
  records: { id: string; label: string }[];
}

interface FieldResult {
  field: string;
  attested: string;
  local: string;
  match: boolean;
  note?: string;
}

type ReplayResponse =
  | { mode: ChainMode; packId: string; source: string; fields: FieldResult[]; ok: boolean; checkout?: string }
  | { mode: ChainMode; packId: string; unavailable: string };

const STEP_MS = 280;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
  try {
    const res = await fetch(url, init);
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    return res.ok ? { ok: true, data: body as T } : { ok: false, message: body.message ?? `Request failed (${res.status}).` };
  } catch {
    return { ok: false, message: "The web server didn't answer." };
  }
}

const FIELD_LABEL: Record<string, string> = {
  asset_id: "Asset ID",
  inputs_hash: "Inputs hash",
  evidence_root: "Evidence root",
  overall: "Verdict",
  tier: "Tier",
  nav_total_minor: "NAV (minor units)",
  code_hash: "Code version",
};

export function AuditScreen({
  assetId,
  name,
  packId,
  groups,
  reportRoot,
  onChainRoot,
  mode,
}: {
  assetId: string;
  name: string;
  packId: string;
  groups: RecordGroup[];
  reportRoot: string;
  onChainRoot: string | null;
  mode: ChainMode;
}) {
  const simulated = mode === "simulated";
  const [recordId, setRecordId] = useState(groups[0]?.records.find((r) => r.id === "C:C03")?.id ?? groups[0]?.records[0]?.id ?? "");
  const [proof, setProof] = useState<ProofInput | null>(null);
  const [walk, setWalk] = useState<Walk | null>(null);
  const [shown, setShown] = useState(0);
  const [checking, setChecking] = useState(false);
  const [proofError, setProofError] = useState<string | null>(null);
  const [replay, setReplay] = useState<ReplayResponse | null>(null);
  const [replaying, setReplaying] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const run = useRef(0);

  const check = async () => {
    const me = ++run.current;
    setChecking(true);
    setProofError(null);
    setProof(null);
    setWalk(null);
    setShown(0);
    const res = await getJson<ProofInput>(`/api/proof/${encodeURIComponent(packId)}/${encodeURIComponent(recordId)}`);
    if (me !== run.current) return;
    if (!res.ok) {
      setProofError(res.message);
      setChecking(false);
      return;
    }
    const w = await walkProof(res.data);
    setProof(res.data);
    setWalk(w);
    const total = revealCount(w);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (let i = 1; i <= total; i++) {
      setShown(i);
      if (!reduce) await sleep(STEP_MS);
      if (me !== run.current) return;
    }
    if (reduce) setShown(total);
    setChecking(false);
  };

  const doReplay = async () => {
    setReplaying(true);
    setReplayError(null);
    const res = await getJson<ReplayResponse>("/api/replay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assetId }),
    });
    setReplaying(false);
    if (res.ok) setReplay(res.data);
    else setReplayError(res.message);
  };

  const target = onChainRoot ?? reportRoot;
  const reached = walk ? walk.leafMatches && walk.root === target : false;
  const total = walk ? revealCount(walk) : 0;
  // The last step produces the root, so it is shown on the root row, not as its own level.
  const levels = walk ? walk.steps.slice(0, -1) : [];
  const top = walk?.steps.at(-1);
  const rootShown = walk ? shown >= levels.length + 2 : false;

  return (
    <div className={s.page}>
      <div className={s.intro}>
        <h1 className={`display ${s.title}`}>Evidence behind {name}</h1>
        <p className={s.lede}>
          Check any single record against the evidence root without seeing the other documents, or replay the whole pack and compare
          every attested field.
        </p>
      </div>

      <div className={s.columns}>
        <section className={s.proofCol} aria-labelledby="proof-title">
          <h2 id="proof-title" className={`display ${s.h2}`}>
            Check a record
          </h2>
          <div className={s.controls}>
            <label className={s.field}>
              <span>Record</span>
              <select value={recordId} onChange={(e) => setRecordId(e.target.value)} disabled={checking}>
                {groups.map((g) => (
                  <optgroup key={g.label} label={g.label}>
                    {g.records.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <button type="button" className={`btn btnMint ${s.primary}`} onClick={() => void check()} disabled={checking || !recordId}>
              {checking ? "Checking…" : "Check a record"}
            </button>
          </div>
          {proofError && (
            <p className={s.error} role="alert">
              {proofError}
            </p>
          )}

          {walk && proof && (
            <div className={s.tree}>
              <ol className={s.path} aria-label="Proof path, from the root down to the record">
                <li className={`${s.node} ${s.rootNode} ${shown >= total ? (!reached ? s.broken : onChainRoot ? s.locked : s.neutral) : rootShown ? "" : s.hidden}`}>
                  <span className={s.nodeLabel}>Evidence root</span>
                  <code className={s.hash}>{walk.root}</code>
                  {top && (
                    <span className={s.sib}>
                      hash of the level below and <code>{top.sibling.slice(0, 12)}…</code> on the {top.side}
                    </span>
                  )}
                  {shown >= total && (
                    <p className={`${s.lock} ${!reached ? s.lockBad : onChainRoot ? s.lockOk : s.lockNeutral}`} role="status">
                      {!reached ? <BlockedIcon size={18} /> : onChainRoot ? <CheckIcon size={18} /> : null}
                      <span>
                        {onChainRoot
                          ? reached
                            ? "Matches the evidence root on Solana"
                            : "Doesn't match the evidence root on Solana"
                          : reached
                            ? "The record is in this report. The report failed, so its root is not on Solana."
                            : "Doesn't match the report's evidence root"}
                      </span>
                      {onChainRoot && simulated && <Simulated />}
                    </p>
                  )}
                </li>
                {[...levels].reverse().map((st, ri) => {
                  const i = levels.length - 1 - ri; // original index; level i+1
                  return (
                    <li key={i} className={`${s.node} ${shown >= i + 2 ? "" : s.hidden}`}>
                      <span className={s.nodeLabel}>Level {i + 1}</span>
                      <code className={s.hash}>{st.hash}</code>
                      <span className={s.sib}>
                        hash of the level below and <code>{st.sibling.slice(0, 12)}…</code> on the {st.side}
                      </span>
                    </li>
                  );
                })}
                <li className={`${s.node} ${s.leafNode} ${shown >= 1 ? "" : s.hidden}`}>
                  <span className={s.nodeLabel}>Record</span>
                  <code className={s.hash}>{walk.leaf}</code>
                  <span className={s.sib}>
                    hash of the record below and its salt <code>{proof.salt.slice(0, 12)}…</code>
                    {!walk.leafMatches && <strong className={s.bad}> (differs from the server&apos;s leaf)</strong>}
                  </span>
                </li>
              </ol>
              <dl className={s.record}>
                {Object.entries(proof.record).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd className={k === "status" && v === "failed" ? s.bad : undefined}>
                      {k === "record_id" || k === "sha256" ? <code>{String(v)}</code> : String(v)}
                    </dd>
                  </div>
                ))}
              </dl>
              <p className={s.note}>Every hash above was computed in this browser. The server&apos;s proof is checked, not trusted.</p>
            </div>
          )}
        </section>

        <section className={s.replayCol} aria-labelledby="replay-title">
          <h2 id="replay-title" className={`display ${s.h2}`}>
            Replay pack
          </h2>
          <p className={s.help}>Runs the pipeline again on the same documents with the pack secret, then compares with the attestation.</p>
          <button type="button" className={`btn ${s.primary}`} onClick={() => void doReplay()} disabled={replaying}>
            {replaying ? "Replaying…" : "Replay pack"}
          </button>
          {replayError && (
            <p className={s.error} role="alert">
              {replayError}
            </p>
          )}
          {replay && "unavailable" in replay && (
            <p className={s.unavailable} role="status">
              Nothing to replay against: {replay.unavailable}.
            </p>
          )}
          {replay && "fields" in replay && <ReplayTable r={replay} simulated={simulated} />}
        </section>
      </div>
    </div>
  );
}

function ReplayTable({ r, simulated }: { r: Extract<ReplayResponse, { fields: FieldResult[] }>; simulated: boolean }) {
  const bad = r.fields.filter((f) => !f.match).length;
  return (
    <div className={s.replay} role="status">
      <p className={`${s.replayHead} ${bad ? s.bad : s.ok}`}>
        {bad ? <BlockedIcon size={22} /> : <CheckIcon size={22} />}
        {bad ? `${bad} of ${r.fields.length} fields don't match` : `All ${r.fields.length} fields match`}
      </p>
      <p className={s.source}>
        Compared with: {r.source} {simulated && <Simulated />}
      </p>
      <table className={s.table}>
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col">Attested</th>
            <th scope="col">Replayed</th>
            <th scope="col">
              <span className="sr-only">Result</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {r.fields.map((f) => (
            <tr key={f.field} className={f.match ? undefined : s.rowBad}>
              <th scope="row">{FIELD_LABEL[f.field] ?? f.field}</th>
              <td>
                <code title={f.attested}>{short(f.attested)}</code>
              </td>
              <td>
                <code title={f.local}>{short(f.local)}</code>
                {f.note && <span className={s.fieldNote}>{f.note}</span>}
              </td>
              <td className={s.result}>
                {f.match ? (
                  <span className={s.ok}>
                    <CheckIcon size={16} /> Match
                  </span>
                ) : (
                  <span className={s.bad}>
                    <BlockedIcon size={16} /> Differs
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {r.checkout && (
        <p className={s.help}>
          To replay at the attested code version, run <code>{r.checkout}</code> yourself, then replay again. Nothing was checked out.
        </p>
      )}
    </div>
  );
}

/** Reveal order: record, each level, the root, then the root locking against Solana. */
const revealCount = (w: Walk) => Math.max(w.steps.length - 1, 0) + 3;

const short = (v: string) => (v.length > 20 ? `${v.slice(0, 8)}…${v.slice(-6)}` : v);
