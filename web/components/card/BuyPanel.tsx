"use client";

import { useEffect, useRef } from "react";
import type { GateView } from "@/lib/shared/chain-types";
import { explorerAddress, explorerTx, shortAddr } from "@/lib/shared/format";
import { BlockedIcon, CheckIcon, ExternalIcon } from "../icons";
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

export function BuyPanel({ state, simulated, explorer }: { state: BuyState; simulated: boolean; explorer: string }) {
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
          <Tx signature={state.result.signature} simulated={simulated} explorer={explorer} failed={false} />
        </div>
      )}
      {state.kind === "result" && !state.result.ok && (
        <div className={`${s.panel} ${s.blocked}`}>
          <p className={s.head}>
            <BlockedIcon size={28} className={s.icon} />
            Purchase blocked by Solana
          </p>
          <p className={s.errorName}>
            <code>{state.result.error}</code> <span className="num">({state.result.code})</span>
          </p>
          <p className={s.body}>
            The gate program&apos;s <code>require_verified</code> refused this asset, so the purchase could not go through.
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
