"use client";

// INQUEST Console, for issuers: choose a pack in the "Inspect a pack" dialog (a zip or a sample),
// watch the inspection, read the report, then Publish to Solana. Choosing closes the dialog and starts
// the inspection; the page itself is only the inspection, so Publish is in view without scrolling. Publishing is the issuer's explicit decision: a PASS creates or
// refreshes the stamp, a FAIL revokes it (the publisher's reconcile decides; we show its action).
// The reveal is presentation only: the evidence API returns the whole report at once (its real time
// is shown), and the rows are then revealed in order at a fixed cadence.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Report } from "@inquest/core";
import { ASSETS } from "@/lib/shared/catalog";
import { CARDS } from "@/lib/shared/cards";
import { certMismatch } from "@/lib/shared/checks";
import type { AssetRow, ChainMode, Network, PublishAction, PublishView } from "@/lib/shared/chain-types";
import { PLOT } from "@/lib/shared/property";
import { call, postJson, reducedMotion, sleep } from "@/lib/client/api";
import { announcePublished } from "@/lib/client/channel";
import { CheckList } from "../card/CheckList";
import { ChainStatus, type ChainStatusState } from "../card/ChainStatus";
import { Verdict } from "../card/Verdict";
import { Plot } from "../plot/Plot";
import { Slab, type ScanState, type SealState } from "../slab/Slab";
import { AssetTable } from "./AssetTable";
import { DocStack } from "./DocStack";
import { PackDialog } from "./PackDialog";
import type { SampleRow } from "./SampleList";
import st from "../card/Stage.module.css";
import s from "./Console.module.css";

const STEP_MS = 350;
const VERDICT_PAUSE_MS = 300;
const LIFT_MS = 680;

const REAL_ESTATE_CHECKS = ["transit_integrity", "owner_match", "asset_id_match", "appraisal_fresh", "insurance_valid", "liabilities_match", "nav_inputs"];

/** What the server returns for an inspected pack (lib/server/intake.ts). */
export interface Inspected {
  packId: string;
  assetId: string;
  known: boolean;
  report: Report;
  runMs: number | null;
  source: { kind: "sample"; file: string } | { kind: "upload"; name: string };
  documents: { name: string; fingerprint: string }[];
}

type Phase = "idle" | "uploading" | "running" | "revealing" | "done";

const VERIFIED: readonly PublishAction[] = ["create", "refresh", "unchanged"];

/** What pressing Publish will do for this report, given the stamp now on Solana. */
export function publishIntent(report: Report, stamp: AssetRow["stamp"]["kind"] | undefined): string {
  const pass = report.overall === "PASS";
  const live = stamp === "verified" || stamp === "other";
  if (pass) return live ? "Publishing this PASS refreshes the stamp on Solana." : "Publishing this PASS creates the stamp on Solana.";
  return live
    ? `Publishing this ${report.overall} revokes the current stamp, so apps refuse the asset.`
    : `This pack didn't pass and there's no stamp to revoke. Publishing leaves Solana unchanged.`;
}

/** Upload with real byte progress (fetch has no upload progress). */
function uploadZip(file: File, onProgress: (p: number) => void): Promise<{ ok: true; data: Inspected } | { ok: false; message: string }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/console/inspect");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.upload.onload = () => onProgress(1);
    xhr.onload = () => {
      let body: { message?: string } = {};
      try {
        body = JSON.parse(xhr.responseText) as { message?: string };
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve({ ok: true, data: body as Inspected });
      else resolve({ ok: false, message: body.message ?? `Upload failed (${xhr.status}).` });
    };
    xhr.onerror = () => resolve({ ok: false, message: "The upload didn't reach the web server. Check your connection and try again." });
    const form = new FormData();
    form.append("pack", file);
    xhr.send(form);
  });
}

export function ConsoleScreen({
  samples,
  initialRows,
  initial,
  mode,
  network,
  explorer,
  enclave,
  embed,
  maxUploadBytes,
}: {
  samples: SampleRow[];
  initialRows: AssetRow[];
  /** ?asset=<id>: that asset's latest pack, shown as already inspected. */
  initial: Inspected | null;
  mode: ChainMode;
  network: Network;
  explorer: string;
  enclave: boolean;
  embed: boolean;
  /** The server's upload limit (MAX_UPLOAD_MB; 4 MB on Vercel, 20 MB otherwise). */
  maxUploadBytes?: number;
}) {
  const simulated = mode === "simulated";
  const [rows, setRows] = useState(initialRows);
  /** The pack being read, by file name, until its report arrives. */
  const [pending, setPending] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [phase, setPhase] = useState<Phase>(initial ? "done" : "idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Inspected | null>(initial);
  const [revealed, setRevealed] = useState(initial ? initial.report.checks.length : 0);
  const [scan, setScan] = useState<ScanState>({ band: null, bands: 7, failed: false });
  const stampOf = (id: string | undefined) => rows.find((r) => r.assetId === id)?.stamp;
  const sealFor = (id: string | undefined): SealState => {
    const st = stampOf(id);
    return st?.kind === "verified" ? { kind: "verified", tier: st.tier, network } : st?.kind === "revoked" ? { kind: "revoked" } : { kind: "none" };
  };
  const [seal, setSeal] = useState<SealState>(sealFor(initial?.assetId));
  const [chainState, setChainState] = useState<ChainStatusState>({ kind: "none" });
  const [published, setPublished] = useState(false);
  const runId = useRef(0);
  const sealRef = useRef(seal);
  useEffect(() => {
    sealRef.current = seal;
  }, [seal]);

  const reveal = useCallback(async (data: Inspected, run: number) => {
    const motion = !reducedMotion();
    setResult(data);
    setPhase("revealing");
    const n = data.report.checks.length;
    for (let i = 0; i < n; i++) {
      if (motion) setScan({ band: i, bands: n, failed: data.report.checks[i]?.status === "failed" });
      setRevealed(i + 1);
      if (motion) await sleep(STEP_MS);
      if (run !== runId.current) return;
    }
    setScan((sc) => ({ ...sc, band: null }));
    if (motion) await sleep(VERDICT_PAUSE_MS);
    if (run !== runId.current) return;
    setPhase("done");
  }, []);

  const clear = () => {
    setError(null);
    setResult(null);
    setRevealed(0);
    setChainState({ kind: "none" });
    setPublished(false);
  };

  /** A server-side problem: back to the dialog, with the message where the pack is chosen. */
  const failed = (message: string) => {
    setError(message);
    setPending(null);
    setPhase("idle");
    setDialogOpen(true);
  };

  const inspectUpload = useCallback(async (file: File) => {
    const run = ++runId.current;
    clear();
    setDialogOpen(false);
    setPending(file.name);
    setProgress(0);
    setPhase("uploading");
    const res = await uploadZip(file, (p) => {
      setProgress(p);
      if (p >= 1) setPhase((ph) => (ph === "uploading" ? "running" : ph));
    });
    if (run !== runId.current) return;
    if (!res.ok) {
      failed(res.message);
      return;
    }
    setPending(null);
    setSeal(sealFor(res.data.assetId));
    await reveal(res.data, run);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal, rows]);

  const inspectSample = useCallback(
    async (sample: string) => {
      const run = ++runId.current;
      clear();
      setDialogOpen(false);
      setPending(sample);
      setPhase("running");
      const res = await postJson<Inspected>("/api/console/inspect", { sample });
      if (run !== runId.current) return;
      if (!res.ok) {
        failed(res.message);
        return;
      }
      setPending(null);
      setSeal(sealFor(res.data.assetId));
      await reveal(res.data, run);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reveal, rows],
  );

  const refreshRows = useCallback(async () => {
    const res = await call<{ rows: AssetRow[] }>("/api/assets");
    if (res.ok) setRows(res.data.rows);
  }, []);

  const publish = useCallback(async () => {
    if (!result) return;
    const run = runId.current;
    setChainState((c) => ({ kind: "publishing", previous: c }));
    const res = await postJson<PublishView>("/api/publish", { packId: result.packId });
    if (run !== runId.current) return;
    if (!res.ok) {
      setChainState({ kind: "error", message: res.message });
      return;
    }
    const pub = res.data;
    setPublished(true);
    announcePublished(result.assetId);
    void refreshRows();
    if (VERIFIED.includes(pub.action)) {
      if (!(sealRef.current.kind === "verified" && pub.action === "unchanged")) setSeal({ kind: "verified", tier: result.report.tier, network, fresh: true });
      setChainState({ kind: "attested", action: pub.action, address: pub.attestation, signatures: pub.signatures });
    } else if (pub.action === "revoke") {
      const cur = sealRef.current;
      if (cur.kind === "verified" && !reducedMotion()) {
        setSeal({ kind: "lifting", tier: cur.tier, network: cur.network });
        await sleep(LIFT_MS);
      }
      setSeal({ kind: "revoked" });
      setChainState({ kind: "revoked", address: pub.attestation, signatures: pub.signatures });
    } else {
      setChainState({ kind: "not_published", address: pub.attestation });
    }
  }, [result, network, refreshRows]);

  const busy = phase === "uploading" || phase === "running" || phase === "revealing";
  const report = result?.report ?? null;
  const asset = ASSETS.find((a) => a.id === result?.assetId);
  const card = asset?.kind === "collectible" ? CARDS[asset.id] : undefined;
  const plot = asset?.kind === "property" ? PLOT : undefined;
  const c03 = report?.checks.find((c) => c.name === "certificate_match");
  const mismatch = report && c03 && report.checks.indexOf(c03) < revealed && c03.status === "failed" ? certMismatch(c03.detail) : null;
  const publishing = chainState.kind === "publishing";
  const canPublish = phase === "done" && !!result && !published && !publishing;
  const marketHref = asset ? `/market/${asset.id}` : null;

  const empty = !result && !pending;
  const openDialog = () => {
    setError(null);
    setDialogOpen(true);
  };
  const status =
    phase === "uploading" ? `Uploading ${pending ?? ""}… ${Math.round(progress * 100)}%` : phase === "running" ? "Reading documents…" : "";

  return (
    <div className={`${s.console} ${embed ? s.embedded : ""}`}>
      {!embed && <h1 className={`display ${s.title}`}>Console</h1>}

      <div className={s.inspection} aria-live="polite">
        {empty ? (
          <div className={s.empty}>
            <p className={s.emptyHead}>No pack inspected yet.</p>
            <p className={s.muted}>Choose an evidence pack: drop a zip or use a sample. The report appears here, then you decide whether to publish it to Solana.</p>
            <button ref={trigger} type="button" className={`btn btnMint ${s.action}`} onClick={openDialog} aria-haspopup="dialog">
              Inspect a pack
            </button>
          </div>
        ) : (
          <>
            <header className={s.subjectHead}>
              <div className={s.subjectText}>
                <h2 className={`display ${s.subjectTitle}`}>{asset ? asset.name : result ? "Uploaded asset" : "Reading the pack…"}</h2>
                {result ? (
                  <p className={s.muted}>
                    <code>{result.assetId}</code> from {result.source.kind === "sample" ? result.source.file : result.source.name}
                    {!result.known && ". Not listed on the partner marketplace."}
                  </p>
                ) : (
                  <p className={s.muted}>
                    {pending} <span className={s.status}>{status}</span>
                  </p>
                )}
              </div>
              {/* aria-disabled, not disabled, while busy: focus returns here when the dialog closes. */}
              <button ref={trigger} type="button" className={`btn ${s.again}`} aria-disabled={busy} onClick={() => !busy && openDialog()} aria-haspopup="dialog">
                Inspect another pack
              </button>
            </header>
            {phase === "uploading" && (
              <div className={s.progress} role="progressbar" aria-label="Uploading" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
                <span className={s.progressBar} style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
            )}
            <div className={s.stage}>
              <div className={`${st.case} ${s.miniCase} ${!result ? s.caseWaiting : ""}`}>
                {card ? (
                  <div className={s.miniSlab}>
                    <Slab card={card} seal={seal} scan={scan} mismatch={mismatch} />
                  </div>
                ) : plot ? (
                  <div className={s.miniPlot}>
                    <Plot plot={plot} seal={seal} scan={scan} />
                  </div>
                ) : result ? (
                  <DocStack assetId={result.assetId} documents={result.documents} report={report} />
                ) : null}
              </div>
              <div className={s.report}>
                <CheckList
                  names={plot ? REAL_ESTATE_CHECKS : undefined}
                  report={report}
                  revealed={revealed}
                  running={phase === "running" || phase === "uploading"}
                  runMs={phase === "done" ? (result?.runMs ?? null) : null}
                />
                {phase === "done" && report && <Verdict report={report} unit={plot ? "unit" : "share"} />}
              </div>
              <section className={`${st.chain} ${s.publish}`} aria-labelledby="publish-title">
                <h2 id="publish-title" className={`${st.h2} ${s.publishTitle}`}>
                  On Solana
                </h2>
                <div className={s.publishBody}>
                  {phase !== "done" || !report ? (
                    <p className={s.muted}>Waiting for the checks. Then you decide whether to publish.</p>
                  ) : (
                    <>
                      {!published && !publishing && chainState.kind !== "error" && <p>{publishIntent(report, stampOf(result?.assetId)?.kind)}</p>}
                      <ChainStatus state={chainState} simulated={simulated} explorer={explorer} enclave={enclave} />
                    </>
                  )}
                </div>
                <div className={s.publishRow}>
                  <button type="button" className={`btn ${canPublish ? "btnMint" : ""} ${st.action}`} disabled={!canPublish} onClick={() => void publish()}>
                    {publishing ? "Publishing…" : published ? "Published" : "Publish to Solana"}
                  </button>
                  {published && marketHref && !embed && (
                    <Link href={marketHref} className={s.textLink}>
                      See it on the partner marketplace
                    </Link>
                  )}
                  {published && result && (
                    <Link href={`/audit/${encodeURIComponent(result.assetId)}`} className={s.textLink} target={embed ? "_top" : undefined}>
                      Check the evidence
                    </Link>
                  )}
                </div>
              </section>
            </div>
          </>
        )}
      </div>

      <div className={s.assetsCol}>
        <AssetTable rows={rows} embed={embed} />
      </div>

      <PackDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        returnFocus={trigger}
        samples={samples}
        error={error}
        onFile={(f) => void inspectUpload(f)}
        onReject={setError}
        onSample={(f) => void inspectSample(f)}
        {...(maxUploadBytes ? { maxUploadBytes } : {})}
      />
    </div>
  );
}
