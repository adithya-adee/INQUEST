// Line glyphs for the three doors on Home. Drawn in bloom, each about what that space handles:
// a pack of documents (issuers), a stall awning (apps that sell), a magnifier over a hash chain
// (auditors). Decorative: the door's heading says the same thing in words.
const P = { width: 56, height: 56, viewBox: "0 0 56 56", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

export function PackGlyph() {
  return (
    <svg {...P}>
      <rect x="10" y="10" width="26" height="34" rx="3" transform="rotate(-8 23 27)" />
      <rect x="18" y="12" width="26" height="34" rx="3" fill="var(--surface)" />
      <path d="M24 22h14M24 28h14M24 34h9" />
      <circle cx="40" cy="42" r="7" fill="var(--bg)" />
      <path d="M37 42l2.2 2.2L43.5 40" />
    </svg>
  );
}

export function StallGlyph() {
  return (
    <svg {...P}>
      <path d="M8 20l4-10h32l4 10" />
      <path d="M8 20c0 4 4 6 6.7 6S20 24 20 20c0 4 3 6 6 6s6-2 6-6c0 4 3 6 6 6s6.7-2 6.7-6" />
      <path d="M12 26v20h32V26" />
      <rect x="20" y="34" width="10" height="12" />
      <path d="M34 34h6v6h-6z" />
    </svg>
  );
}

export function AuditGlyph() {
  return (
    <svg {...P}>
      <circle cx="14" cy="14" r="4" />
      <circle cx="14" cy="30" r="4" />
      <circle cx="30" cy="22" r="4" />
      <path d="M17.5 16l9 4.5M17.5 28l9-4.5" />
      <circle cx="36" cy="36" r="10" />
      <path d="M43 43l7 7" />
      <path d="M32 36h8M36 32v8" />
    </svg>
  );
}
