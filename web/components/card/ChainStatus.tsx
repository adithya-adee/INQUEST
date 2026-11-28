import type { PublishAction } from "@/lib/shared/chain-types";
import { explorerAddress, explorerTx, shortAddr } from "@/lib/shared/format";
import { BlockedIcon, CheckIcon, ExternalIcon } from "../icons";
import { Simulated } from "../Simulated";
import s from "./ChainStatus.module.css";

export type ChainStatusState =
  | { kind: "none" }
  | { kind: "publishing"; previous: ChainStatusState }
  | { kind: "attested"; action: PublishAction | null; address: string; signatures: string[] }
  | { kind: "revoked"; address: string; signatures: string[] }
  | { kind: "not_published"; address: string }
  | { kind: "error"; message: string };

const ATTESTED: Record<string, string> = {
  create: "Stamp created on Solana",
  refresh: "Stamp refreshed on Solana",
  unchanged: "Stamp already current",
};

function Proof({ address, signatures, simulated, explorer }: { address: string; signatures: string[]; simulated: boolean; explorer: string }) {
  if (simulated) {
    return (
      <p className={s.proof}>
        <code title={address}>{shortAddr(address)}</code>
        <Simulated />
        <span className={s.muted}>No transaction sent</span>
      </p>
    );
  }
  const sig = signatures[0];
  return (
    <p className={s.proof}>
      <a href={explorerAddress(address, explorer)} target="_blank" rel="noreferrer" className={s.link}>
        <code>{shortAddr(address)}</code>
        <ExternalIcon />
        <span className="sr-only">(attestation on Solana Explorer, opens in a new tab)</span>
      </a>
      {sig && (
        <a href={explorerTx(sig, explorer)} target="_blank" rel="noreferrer" className={s.link}>
          Transaction <ExternalIcon />
        </a>
      )}
    </p>
  );
}

export function ChainStatus({
  state,
  simulated,
  explorer,
  enclave = false,
}: {
  state: ChainStatusState;
  simulated: boolean;
  explorer: string;
  /** PUBLISH_MODE=enclave: the enclave signed, not this server. */
  enclave?: boolean;
}) {
  const signer = enclave ? <p className={`${s.proof} ${s.muted}`}>Signed by the enclave.</p> : null;
  switch (state.kind) {
    case "publishing":
      return <p className={s.line}>{simulated ? "Publishing to Solana (simulated)…" : "Publishing to Solana…"}</p>;
    case "attested":
      return (
        <div className={`${s.box} ${s.ok}`}>
          <p className={s.line}>
            <CheckIcon className={s.icon} />
            <strong>{state.action ? ATTESTED[state.action] : "Stamped on Solana"}</strong>
          </p>
          <Proof address={state.address} signatures={state.signatures} simulated={simulated} explorer={explorer} />
          {state.action && signer}
        </div>
      );
    case "revoked":
      return (
        <div className={`${s.box} ${s.bad}`}>
          <p className={s.line}>
            <BlockedIcon className={s.icon} />
            <strong>Stamp revoked. The failed report closed it.</strong>
          </p>
          <Proof address={state.address} signatures={state.signatures} simulated={simulated} explorer={explorer} />
          {signer}
        </div>
      );
    case "not_published":
      return <p className={s.line}>Nothing to revoke: this pack didn&apos;t pass and there was no stamp, so Solana is unchanged.</p>;
    case "error":
      return (
        <p className={s.error} role="alert">
          Publishing failed: {state.message}
        </p>
      );
    default:
      return <p className={`${s.line} ${s.muted}`}>Not published yet.</p>;
  }
}
