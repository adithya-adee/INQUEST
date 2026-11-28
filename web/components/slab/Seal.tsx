// The stamp that sits on the slab label. "verified" is a filled Verdigris seal; "revoked" is an
// outlined Stamp red mark. Both carry words, not just colour.
import { useId } from "react";
import type { Network } from "@/lib/shared/chain-types";

export function VerifiedSeal({ tier, network }: { tier: number; network: Network }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 120 120" width="100%" height="100%" role="img" aria-label={`Verified on Solana, tier ${tier}, ${network}`}>
      <defs>
        <path id={`${id}-top`} d="M 14 60 A 46 46 0 0 1 106 60" />
        <path id={`${id}-bot`} d="M 15 60 A 45 45 0 0 0 105 60" />
      </defs>
      <circle cx="60" cy="60" r="57" fill="#9ff2cf" />
      <circle cx="60" cy="60" r="52" fill="none" stroke="#1f0d26" strokeWidth="1.8" />
      <circle cx="60" cy="60" r="31" fill="#1f0d26" />
      <text fill="#1f0d26" fontSize="10.5" fontWeight="800" letterSpacing="0.9" style={{ fontFamily: "var(--sans)", fontWeight: 800 }}>
        <textPath href={`#${id}-top`} startOffset="50%" textAnchor="middle">
          VERIFIED ON SOLANA
        </textPath>
      </text>
      <text fill="#1f0d26" fontSize="9" fontWeight="700" letterSpacing="1.2" style={{ fontFamily: "var(--sans)", fontWeight: 800 }}>
        <textPath href={`#${id}-bot`} startOffset="50%" textAnchor="middle" dominantBaseline="hanging">
          {`TIER ${tier}  ${network.toUpperCase()}`}
        </textPath>
      </text>
      <path d="M46 61l9.5 9.5L75 51" fill="none" stroke="#9ff2cf" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function RevokedMark() {
  return (
    <svg viewBox="0 0 120 120" width="100%" height="100%" role="img" aria-label="Attestation revoked">
      <circle cx="60" cy="60" r="55" fill="#fbf4ff" stroke="#b3262b" strokeWidth="3.5" strokeDasharray="7 5" />
      <circle cx="60" cy="48" r="16" fill="none" stroke="#b3262b" strokeWidth="4" />
      <path d="M49 59L71 37" stroke="#b3262b" strokeWidth="4" />
      <text x="60" y="88" textAnchor="middle" fill="#b3262b" fontSize="15" fontWeight="800" letterSpacing="1.5" style={{ fontFamily: "var(--sans)", fontWeight: 800 }}>
        REVOKED
      </text>
    </svg>
  );
}
