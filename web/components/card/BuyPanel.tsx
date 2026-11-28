"use client";

import { useEffect, useRef } from "react";
import type { GateView } from "@/lib/shared/chain-types";
import { explorerAddress, explorerTx, shortAddr } from "@/lib/shared/format";
import { BlockedIcon, CheckIcon, ExternalIcon, SparkleIcon } from "../icons";
import { Simulated } from "../Simulated";
import s from "./BuyPanel.module.css";

export type BuyState =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "result"; result: GateView }
  | { kind: "error"; message: string };

function Tx({ signature, simulated, failed, explorer }: { signature: string | null; simulated: boolean; failed: boolean; explorer: string }) {
  if (simulated) {
    return (
      <p className={s.tx}>
        <Simulated />
        <span>No transaction sent. The gate&apos;s checks ran against the simulated chain.</span>
      </p>
    );
  }
  if (!signature) return <p className={s.tx}>Refused before sending, so there is no transaction.</p>;
  return (
    <p className={s.tx}>
      <a href={explorerTx(signature, explorer)} target="_blank" rel="noreferrer" className={s.link}>
        {failed ? "Failed transaction" : "Transaction"} <code>{shortAddr(signature, 8)}</code>
        <ExternalIcon />
        <span className="sr-only">(Solana Explorer, devnet, opens in a new tab)</span>
      </a>
    </p>
  );
}

/**
 * What happened, in the buyer's words. The stamp already says "Blocked by Solana"; this says why.
 */
export function blockedHeadline(error: string, revoked: boolean, noun: "card" | "property"): string {
  switch (error) {
    case "AttestationMissing":
      return revoked ? `This ${noun}'s verification was revoked` : `This ${noun} has no verification on Solana`;
    case "Expired":
      return `This ${noun}'s verification has expired`;
    case "Stale":
      return `This ${noun}'s evidence is too old`;
    case "AssetMismatch":
      return `The verification is for a different ${noun}`;
    case "ChecksNotPassed":
      return `This ${noun} didn't pass every check`;
    case "UntrustedIssuer":
    case "WrongAddress":
      return "The verification wasn't issued by INQUEST";
    case "MalformedAttestation":
      return "The verification on Solana is unreadable";
    case "InvalidAssetId":
      return `This ${noun}'s ID isn't valid`;
    default:
      return "The gate program refused this purchase";
  }
}

export function BuyPanel({
  state,
  simulated,
  explorer,
  owned = 0,
  unit = "share",
  revoked = false,
  noun = "card",
}: {
  state: BuyState;
  simulated: boolean;
  explorer: string;
  /** Purchases the gate allowed this visit. */
  owned?: number;
  unit?: "share" | "unit";
  /** The attestation was closed by a failed report during this visit. */
  revoked?: boolean;
  noun?: "card" | "property";
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.kind !== "result" && state.kind !== "error") return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    ref.current?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [state]);
  return (
    <div aria-live="assertive" ref={ref} className={s.anchor}>
      {state.kind === "error" && (
        <p className={s.error} role="alert">
          {state.message}
        </p>
      )}
      {state.kind === "result" && state.result.ok && (
        <div className={`${s.panel} ${s.allowed}`}>
          <p className={s.head}>
            <CheckIcon size={28} className={s.icon} />
            Purchase allowed by Solana
          </p>
          <p className={s.body}>
            <code>require_verified</code> passed for <code>{state.result.assetId}</code>.
          </p>
          {owned > 0 && (
            <p className={s.owned} key={owned}>
              <span className={s.token} aria-hidden>
                <SparkleIcon size={14} />
              </span>
              <span>
                <strong>
                  You own {owned} {unit}
                  {owned === 1 ? "" : "s"}
                </strong>{" "}
                <span className={s.ownedNote}>Demo purchase: no payment is taken.</span>
              </span>
            </p>
          )}
          <Tx signature={state.result.signature} simulated={simulated} explorer={explorer} failed={false} />
        </div>
      )}
      {state.kind === "result" && !state.result.ok && (
        <div className={`${s.panel} ${s.blocked}`}>
          <p className={s.head}>
            <BlockedIcon size={24} className={s.icon} />
            {blockedHeadline(state.result.error, revoked, noun)}
          </p>
          <p className={s.body}>
            The gate program&apos;s <code>require_verified</code> refused it with{" "}
            <code className={s.errorName}>{state.result.error}</code> <span className="num">({state.result.code})</span>, so the
            purchase could not go through.
          </p>
          <p className={s.program}>
            Gate program{" "}
            {simulated ? (
              <code title={state.result.program}>{shortAddr(state.result.program)}</code>
            ) : (
              <a href={explorerAddress(state.result.program, explorer)} target="_blank" rel="noreferrer" className={s.link}>
                <code>{shortAddr(state.result.program)}</code>
                <ExternalIcon />
              </a>
            )}
          </p>
          <Tx signature={state.result.signature} simulated={simulated} explorer={explorer} failed />
        </div>
      )}
    </div>
  );
}
