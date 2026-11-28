"use client";

// Inspect, stamp, buy, forgery and the blocked purchase, on one screen. The choreography is
// presentation only: the evidence API returns the whole report at once (its real time is
// shown), and the rows are then revealed in order at a fixed cadence.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Report } from "@inquest/core";
import type { Asset } from "@/lib/shared/catalog";
import type { CardFace } from "@/lib/shared/cards";
import type { PlotFace } from "@/lib/shared/property";
import type { AttestationView, ChainMode, GateView, Network, PublishAction, PublishView } from "@/lib/shared/chain-types";
import { certMismatch } from "@/lib/shared/checks";
import { money } from "@/lib/shared/format";
import { BlockedIcon } from "../icons";
import { Plot } from "../plot/Plot";
import { Slab, type ScanState, type SealState } from "../slab/Slab";
import { BuyPanel, type BuyState } from "./BuyPanel";
import { CheckList } from "./CheckList";
import { ChainStatus, type ChainStatusState } from "./ChainStatus";
import { PackPicker } from "./PackPicker";
import { Verdict } from "./Verdict";
import s from "./CardScreen.module.css";

const STEP_MS = 350;
const VERDICT_PAUSE_MS = 300;
const LIFT_MS = 680; // matches the seal's peel-and-drop animation

type Phase = "idle" | "running" | "revealing" | "done";

interface InspectResponse {
  packId: string;
  report: Report;
  runMs: number;
}

type ApiResult<T> = { ok: true; data: T } | { ok: false; message: string };

async function call<T>(url: string, init: RequestInit): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, init);
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) return { ok: false, message: body.message ?? `Request failed (${res.status}).` };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, message: "The web server didn't answer. Check that `pnpm --filter @inquest/web dev` is running." };
  }
}

const postJson = <T,>(url: string, body: unknown) =>
  call<T>(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const VERIFIED_ACTIONS: readonly PublishAction[] = ["create", "refresh", "unchanged"];

/** What is being verified: a graded card (the demo's focus) or a property. */
export type Subject = { kind: "card"; card: CardFace } | { kind: "plot"; plot: PlotFace };

const REAL_ESTATE_CHECKS = [
  "transit_integrity",
  "owner_match",
  "asset_id_match",
  "appraisal_fresh",
  "insurance_valid",
  "liabilities_match",
  "nav_inputs",
];

function listingFor(subject: Subject): { title: string; sub: string; price: string } {
  if (subject.kind === "card") {
    const c = subject.card;
    return {
      title: `${c.name}${c.variant ? `, ${c.variant.toLowerCase()}` : ""}`,
      sub: `${c.set}, card ${c.number}. Graded ${c.grade} by ${c.grader}, held at ${c.custodian.replace(/\.$/, "")}.`,
      price: `${c.shares} shares at ${money(c.pricePerShareMinor, c.currency)} each`,
    };
  }
  const p = subject.plot;
  return {
    title: p.name,
    sub: `Survey ${p.survey}. Owned by ${p.owner}.`,
    price: `${p.units.toLocaleString("en-IN")} units at ${money(p.pricePerUnitMinor, p.currency)} each`,
  };
}

export function CardScreen({
  asset,
  subject,
  mode,
  network,
  initialAttestation,
  explorer,
}: {
  asset: Asset;
  subject: Subject;
  mode: ChainMode;
  /** simulated, localnet or devnet: shown on the seal. */
  network: Network;
  initialAttestation: AttestationView | null;
  /** Solana Explorer query for links (devnet or a local validator). */
  explorer: string;
}) {
  const simulated = mode === "simulated";
  const [scenario, setScenario] = useState(asset.scenarios[0]?.key ?? "clean");
  const [phase, setPhase] = useState<Phase>("idle");
  const [report, setReport] = useState<Report | null>(null);
  const [runMs, setRunMs] = useState<number | null>(null);
  const [revealed, setRevealed] = useState(0);
  const [scan, setScan] = useState<ScanState>({ band: null, bands: 7, failed: false });
  const [seal, setSeal] = useState<SealState>(
    initialAttestation?.overall === "PASS" ? { kind: "verified", tier: initialAttestation.tier, network } : { kind: "none" },
  );
  const [chainState, setChainState] = useState<ChainStatusState>(
    initialAttestation ? { kind: "attested", action: null, address: initialAttestation.address, signatures: [] } : { kind: "none" },
  );
  const [buy, setBuy] = useState<BuyState>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const runId = useRef(0);
  // Shares the gate allowed this visit. The demo takes no payment.
  const [owned, setOwned] = useState(0);
  const sealRef = useRef(seal);
  useEffect(() => {
    sealRef.current = seal;
  }, [seal]);

  const applyPublish = useCallback(
    async (pub: PublishView, rep: Report, run: number) => {
      const motion = !reducedMotion();
      if (VERIFIED_ACTIONS.includes(pub.action)) {
        const already = sealRef.current.kind === "verified";
        if (!(already && pub.action === "unchanged")) setSeal({ kind: "verified", tier: rep.tier, network, fresh: true });
        setChainState({ kind: "attested", action: pub.action, address: pub.attestation, signatures: pub.signatures });
        return;
      }
      if (pub.action === "revoke") {
        const cur = sealRef.current;
        if (cur.kind === "verified" && motion) {
          setSeal({ kind: "lifting", tier: cur.tier, network: cur.network });
          await sleep(LIFT_MS);
          if (run !== runId.current) return;
        }
        setSeal({ kind: "revoked" });
        setChainState({ kind: "revoked", address: pub.attestation, signatures: pub.signatures });
        return;
      }
      // noop: a non-PASS report and nothing on chain to close.
      setChainState({ kind: "not_published", address: pub.attestation });
    },
    [network],
  );

  const inspect = useCallback(
    async (upload?: FormData) => {
      const run = ++runId.current;
      const motion = !reducedMotion();
      setPhase("running");
      setError(null);
      setReport(null);
      setRunMs(null);
      setRevealed(0);
      setBuy({ kind: "idle" });

      const res = upload
        ? await call<InspectResponse>("/api/inspect", { method: "POST", body: upload })
        : await postJson<InspectResponse>("/api/inspect", { assetId: asset.id, scenario });
      if (run !== runId.current) return;
      if (!res.ok) {
        setError(res.message);
        setPhase("idle");
        return;
      }
      const rep = res.data.report;
      setReport(rep);
      setRunMs(res.data.runMs);
      setPhase("revealing");
      // Publish starts now; its result is shown after the reveal.
      setChainState((c) => ({ kind: "publishing", previous: c }));
      const published = postJson<PublishView>("/api/publish", { packId: res.data.packId });

      const n = rep.checks.length;
      for (let i = 0; i < n; i++) {
        if (motion) setScan({ band: i, bands: n, failed: rep.checks[i]?.status === "failed" });
        setRevealed(i + 1);
        if (motion) await sleep(STEP_MS);
        if (run !== runId.current) return;
      }
      setScan((sc) => ({ ...sc, band: null }));
      if (motion) await sleep(VERDICT_PAUSE_MS);
      if (run !== runId.current) return;
      setPhase("done");

      const pub = await published;
      if (run !== runId.current) return;
      if (!pub.ok) {
        setChainState({ kind: "error", message: pub.message });
        return;
      }
      await applyPublish(pub.data, rep, run);
    },
    [asset.id, scenario, applyPublish],
  );

  const buyShare = useCallback(async () => {
    setBuy({ kind: "pending" });
    const res = await postJson<GateView>("/api/buy", { assetId: asset.id });
    setBuy(res.ok ? { kind: "result", result: res.data } : { kind: "error", message: res.message });
    if (res.ok && res.data.ok) setOwned((n) => n + 1);
  }, [asset.id]);

  const busy = phase === "running" || phase === "revealing";
  const c03 = report?.checks.find((c) => c.name === "certificate_match");
  const c03Shown = report && c03 ? report.checks.indexOf(c03) < revealed : false;
  const mismatch = c03Shown && c03?.status === "failed" ? certMismatch(c03.detail) : null;
  const chainBusy = chainState.kind === "publishing";
  const listing = listingFor(subject);
  const inspectLabel = subject.kind === "card" ? "Inspect card" : "Inspect property";
  const buyLabel = subject.kind === "card" ? "Buy share" : "Buy unit";
  // The next action is the mint button: inspect until a seal is on the slab, then buy.
  const buyReady = seal.kind === "verified" && !busy && !chainBusy;
  const blocked = buy.kind === "result" && !buy.result.ok ? buy.result : null;

  return (
    <div className={s.stage}>
      <div className={s.caseCol}>
        <div className={s.case}>
          {subject.kind === "card" ? (
            <div className={s.slabWrap}>
              <Slab card={subject.card} seal={seal} scan={scan} mismatch={mismatch} />
            </div>
          ) : (
            <div className={s.plotWrap}>
              <Plot plot={subject.plot} seal={seal} scan={scan} />
            </div>
          )}
        </div>
      </div>

      <div className={s.panel}>
        <section className={s.listing} aria-labelledby="card-title">
          <h1 id="card-title" className={`display ${s.title}`}>
            {listing.title}
          </h1>
          <p className={s.sub}>{listing.sub}</p>
          <p className={`${s.price} num`}>{listing.price}</p>
        </section>

        <section className={s.inspect} aria-label={inspectLabel}>
          <PackPicker asset={asset} value={scenario} onChange={setScenario} disabled={busy} onUpload={(f) => void inspect(f)} />
          <button type="button" className={`btn ${buyReady ? "" : "btnMint"} ${s.action}`} onClick={() => void inspect()} disabled={busy}>
            {busy ? "Inspecting…" : inspectLabel}
          </button>
          {error && (
            <p className={s.error} role="alert">
              {error}
            </p>
          )}
        </section>

        <CheckList names={subject.kind === "plot" ? REAL_ESTATE_CHECKS : undefined} report={report} revealed={revealed} running={phase === "running"} runMs={phase === "done" ? runMs : null} />

        <div aria-live="polite">{phase === "done" && report && <Verdict report={report} unit={subject.kind === "plot" ? "unit" : "share"} />}</div>

        <section className={s.chain} aria-labelledby="chain-title">
          <div className={s.chainHead}>
            <h2 id="chain-title" className={s.h2}>
              On Solana
            </h2>
          </div>
          <ChainStatus state={chainState} simulated={simulated} explorer={explorer} />
          <div className={`${s.buyWrap} ${blocked ? s.shake : ""}`}>
            <button
              type="button"
              className={`btn ${buyReady ? `btnMint ${s.invite}` : ""} ${s.action}`}
              onClick={() => void buyShare()}
              disabled={buy.kind === "pending" || busy || chainBusy}
            >
              {buy.kind === "pending" ? "Buying…" : buyLabel}
            </button>
            {blocked && (
              <span className={s.blockStamp}>
                <span className={s.blockWord}>
                  <BlockedIcon size={44} />
                  Blocked
                </span>{" "}
                <span className={s.blockBy}>by Solana</span>{" "}
                <code className={s.blockCode}>{blocked.error}</code>
              </span>
            )}
          </div>
          <BuyPanel
            state={buy}
            simulated={simulated}
            explorer={explorer}
            owned={owned}
            unit={subject.kind === "card" ? "share" : "unit"}
            revoked={chainState.kind === "revoked"}
            noun={subject.kind === "card" ? "card" : "property"}
          />
        </section>

        {phase === "done" && subject.kind === "card" && (
          <p className={s.auditLink}>
            <Link href={`/card/${asset.id}/audit`}>Check the evidence</Link> record by record, or replay the pack.
          </p>
        )}
      </div>
    </div>
  );
}

