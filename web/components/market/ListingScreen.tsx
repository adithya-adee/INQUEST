"use client";

// A Tidemark listing. Tidemark is a partner app: it never inspects or uploads anything. It shows
// the INQUEST stamp it reads from Solana, and its Buy button sends require_verified, so the Solana
// program decides. The badge follows the chain live: when the issuer publishes in the INQUEST
// Console, the seal presses on or peels off here.
import { useCallback, useEffect, useRef, useState } from "react";
import type { CardFace } from "@/lib/shared/cards";
import type { PlotFace } from "@/lib/shared/property";
import type { AttestationView, ChainMode, GateView, Network } from "@/lib/shared/chain-types";
import { money } from "@/lib/shared/format";
import { call, postJson, reducedMotion, sleep } from "@/lib/client/api";
import { onPublished } from "@/lib/client/channel";
import { BlockedIcon, CheckIcon } from "../icons";
import { Plot } from "../plot/Plot";
import { Simulated } from "../Simulated";
import { Slab, type ScanState, type SealState } from "../slab/Slab";
import { BuyPanel, type BuyState } from "../card/BuyPanel";
import s from "../card/Stage.module.css";
import m from "./ListingScreen.module.css";

export type Subject = { kind: "card"; card: CardFace } | { kind: "plot"; plot: PlotFace };

const LIFT_MS = 680; // the seal's peel-and-drop animation
const POLL_MS = 5000;
const IDLE_SCAN: ScanState = { band: null, bands: 7, failed: false };

function listingFor(subject: Subject): { title: string; sub: string; price: string } {
  if (subject.kind === "card") {
    const c = subject.card;
    return {
      title: `${c.name}${c.variant ? `, ${c.variant.toLowerCase()}` : ""}`,
      sub: `${c.set}, card ${c.number}. Graded ${c.grade} by ${c.grader}, held at ${c.custodian.replace(/\.$/, "")}.`,
      price: c.forSale ? `${c.shares} shares at ${money(c.pricePerShareMinor, c.currency)} each` : "Not for sale",
    };
  }
  const p = subject.plot;
  return {
    title: p.name,
    sub: `Survey ${p.survey}. Owned by ${p.owner}.`,
    price: `${p.units.toLocaleString("en-IN")} units at ${money(p.pricePerUnitMinor, p.currency)} each`,
  };
}

const day = (secs: number) => new Date(secs * 1000).toISOString().slice(0, 10);

type Badge = { kind: "verified"; att: AttestationView } | { kind: "revoked" } | { kind: "none" };

export function ListingScreen({
  assetId,
  subject,
  mode,
  network,
  initialAttestation,
  initialRevoked,
  explorer,
  forSale,
}: {
  assetId: string;
  subject: Subject;
  mode: ChainMode;
  network: Network;
  initialAttestation: AttestationView | null;
  /** No stamp now, and the last publish this session revoked it. */
  initialRevoked: boolean;
  explorer: string;
  forSale: boolean;
}) {
  const simulated = mode === "simulated";
  const initialBadge: Badge =
    initialAttestation?.overall === "PASS" ? { kind: "verified", att: initialAttestation } : initialRevoked ? { kind: "revoked" } : { kind: "none" };
  const [badge, setBadge] = useState<Badge>(initialBadge);
  const [seal, setSeal] = useState<SealState>(
    initialBadge.kind === "verified" ? { kind: "verified", tier: initialBadge.att.tier, network } : initialBadge.kind === "revoked" ? { kind: "revoked" } : { kind: "none" },
  );
  const [buy, setBuy] = useState<BuyState>({ kind: "idle" });
  const [owned, setOwned] = useState(0);
  const badgeRef = useRef(badge);
  useEffect(() => {
    badgeRef.current = badge;
  }, [badge]);

  /** Read the stamp from the chain and animate any change. */
  const refresh = useCallback(async () => {
    const res = await call<{ attestation: AttestationView | null }>(`/api/attestation/${encodeURIComponent(assetId)}`);
    if (!res.ok) return;
    const att = res.data.attestation;
    const prev = badgeRef.current;
    if (att?.overall === "PASS") {
      const changed = prev.kind !== "verified" || prev.att.address !== att.address || prev.att.asOf !== att.asOf || prev.att.expiry !== att.expiry;
      if (!changed) return;
      setBadge({ kind: "verified", att });
      setSeal({ kind: "verified", tier: att.tier, network, fresh: true });
      setBuy({ kind: "idle" });
    } else if (prev.kind === "verified") {
      setBadge({ kind: "revoked" });
      setBuy({ kind: "idle" });
      if (!reducedMotion()) {
        setSeal({ kind: "lifting", tier: prev.att.tier, network });
        await sleep(LIFT_MS);
      }
      setSeal({ kind: "revoked" });
    }
  }, [assetId, network]);

  useEffect(() => {
    const off = onPublished((id) => {
      if (id === assetId) void refresh();
    });
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [assetId, refresh]);

  const buyNow = useCallback(async () => {
    setBuy({ kind: "pending" });
    const res = await postJson<GateView>("/api/buy", { assetId });
    setBuy(res.ok ? { kind: "result", result: res.data } : { kind: "error", message: res.message });
    if (res.ok && res.data.ok) setOwned((n) => n + 1);
  }, [assetId]);

  const listing = listingFor(subject);
  const unit = subject.kind === "card" ? "share" : "unit";
  const buyLabel = subject.kind === "card" ? "Buy share" : "Buy unit";
  const blocked = buy.kind === "result" && !buy.result.ok ? buy.result : null;

  return (
    <div className={s.stage}>
      <div className={s.caseCol}>
        <div className={s.case}>
          {subject.kind === "card" ? (
            <div className={s.slabWrap}>
              <Slab card={subject.card} seal={seal} scan={IDLE_SCAN} mismatch={null} />
            </div>
          ) : (
            <div className={s.plotWrap}>
              <Plot plot={subject.plot} seal={seal} scan={IDLE_SCAN} />
            </div>
          )}
        </div>
      </div>

      <div className={s.panel}>
        <section className={s.listing} aria-labelledby="listing-title">
          <h1 id="listing-title" className={`display ${s.title}`}>
            {listing.title}
          </h1>
          <p className={s.sub}>{listing.sub}</p>
          <p className={`${s.price} num`}>{listing.price}</p>
        </section>

        <section className={`${m.badge} ${badge.kind === "verified" ? m.ok : badge.kind === "revoked" ? m.bad : ""}`} aria-live="polite" aria-label="INQUEST verification">
          {badge.kind === "verified" ? (
            <>
              <p className={m.badgeHead}>
                <CheckIcon size={24} className={m.icon} />
                Verified by INQUEST, tier {badge.att.tier}
                {simulated && <Simulated />}
              </p>
              <p className={m.badgeSub}>Stamp read from Solana. Valid until {day(badge.att.expiry)}.</p>
            </>
          ) : badge.kind === "revoked" ? (
            <>
              <p className={m.badgeHead}>
                <BlockedIcon size={24} className={m.icon} />
                Verification revoked
              </p>
              <p className={m.badgeSub}>The issuer&apos;s latest evidence failed INQUEST&apos;s checks, so the stamp was removed.</p>
            </>
          ) : (
            <>
              <p className={m.badgeHead}>Not verified by INQUEST</p>
              <p className={m.badgeSub}>There&apos;s no INQUEST stamp for this {subject.kind === "card" ? "card" : "property"} on Solana yet.</p>
            </>
          )}
        </section>

        {forSale && (
          <section className={s.chain} aria-label="Buy">
            <div className={`${s.buyWrap} ${blocked ? s.shake : ""}`}>
              <button
                type="button"
                className={`btn ${badge.kind === "verified" ? "btnMint" : ""} ${s.action}`}
                onClick={() => void buyNow()}
                disabled={buy.kind === "pending"}
              >
                {buy.kind === "pending" ? "Buying…" : buyLabel}
              </button>
              {blocked && (
                <span className={s.blockStamp}>
                  <span className={s.blockWord}>
                    <BlockedIcon size={44} />
                    Blocked
                  </span>{" "}
                  <span className={s.blockBy}>by Solana</span> <code className={s.blockCode}>{blocked.error}</code>
                </span>
              )}
            </div>
            <BuyPanel
              state={buy}
              simulated={simulated}
              explorer={explorer}
              owned={owned}
              unit={unit}
              revoked={badge.kind === "revoked"}
              noun={subject.kind === "card" ? "card" : "property"}
            />
          </section>
        )}

        <aside className={m.uses} aria-labelledby="uses-title">
          <h2 id="uses-title" className={m.usesTitle}>
            How this app uses INQUEST
          </h2>
          <p>Before a sale, Tidemark&apos;s checkout adds one instruction to the buyer&apos;s transaction:</p>
          <pre className={m.code}>
            <code>require_verified(&quot;{assetId}&quot;)</code>
          </pre>
          <p>If the asset has no valid, passing INQUEST stamp, Solana rejects the whole transaction. Tidemark never sees the documents.</p>
        </aside>
      </div>
    </div>
  );
}
