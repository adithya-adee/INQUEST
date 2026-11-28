// The stamp that sits on the slab label. "verified" is a filled Verdigris seal; "revoked" is an
// outlined Stamp red mark. Both carry words, not just colour.
import { useId } from "react";

export function VerifiedSeal({ tier, simulated }: { tier: number; simulated: boolean }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 120 120" width="100%" height="100%" role="img" aria-label={`Verified on Solana, tier ${tier}${simulated ? ", simulated" : ""}`}>
      <defs>
        <path id={`${id}-top`} d="M 14 60 A 46 46 0 0 1 106 60" />
        <path id={`${id}-bot`} d="M 15 60 A 45 45 0 0 0 105 60" />
      </defs>
      <circle cx="60" cy="60" r="57" fill="#12715b" />
      <circle cx="60" cy="60" r="52" fill="none" stroke="#fafbfa" strokeWidth="1.5" />
      <circle cx="60" cy="60" r="31" fill="none" stroke="#fafbfa" strokeWidth="1" opacity="0.6" />
      <text fill="#fafbfa" fontSize="10.5" fontWeight="800" letterSpacing="0.9" style={{ fontFamily: "var(--sans)" }}>
        <textPath href={`#${id}-top`} startOffset="50%" textAnchor="middle">
          VERIFIED ON SOLANA
        </textPath>
      </text>
      <text fill="#fafbfa" fontSize="9" fontWeight="700" letterSpacing="1.2" style={{ fontFamily: "var(--sans)" }}>
        <textPath href={`#${id}-bot`} startOffset="50%" textAnchor="middle" dominantBaseline="hanging">
          {simulated ? `TIER ${tier}  SIMULATED` : `TIER ${tier}  DEVNET`}
        </textPath>
      </text>
      <path d="M46 61l9.5 9.5L75 51" fill="none" stroke="#fafbfa" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function RevokedMark() {
  return (
    <svg viewBox="0 0 120 120" width="100%" height="100%" role="img" aria-label="Attestation revoked">
      <circle cx="60" cy="60" r="55" fill="rgba(250,251,250,0.92)" stroke="#b42318" strokeWidth="3" strokeDasharray="7 5" />
      <circle cx="60" cy="48" r="16" fill="none" stroke="#b42318" strokeWidth="4" />
      <path d="M49 59L71 37" stroke="#b42318" strokeWidth="4" />
      <text x="60" y="88" textAnchor="middle" fill="#b42318" fontSize="15" fontWeight="800" letterSpacing="1.5" style={{ fontFamily: "var(--sans)" }}>
        REVOKED
      </text>
    </svg>
  );
}
