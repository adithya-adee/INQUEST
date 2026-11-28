// Verified and blocked always pair colour with one of these shapes and a word.

type P = { size?: number; className?: string; title?: string };

const a11y = (title?: string) => (title ? { role: "img", "aria-label": title } : { "aria-hidden": true });

export function CheckIcon({ size = 20, className, title }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" className={className} {...a11y(title)}>
      <circle cx="10" cy="10" r="9" fill="currentColor" />
      <path d="M5.8 10.4l2.7 2.7 5.7-6" fill="none" stroke="var(--icon-on, #1f0d26)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function BlockedIcon({ size = 20, className, title }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" className={className} {...a11y(title)}>
      <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2.4" />
      <path d="M4.6 15.4L15.4 4.6" stroke="currentColor" strokeWidth="2.4" />
    </svg>
  );
}

/** Needs review: neither passed nor failed. An outlined circle with an eye-level bar. */
export function ReviewIcon({ size = 20, className, title }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" className={className} {...a11y(title)}>
      <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2.2" />
      <path d="M6 10h8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

export function PendingIcon({ size = 20, className }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" className={className} aria-hidden>
      <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.5 2.5" />
    </svg>
  );
}

export function ChevronLeft({ size = 16, className }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} aria-hidden>
      <path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ExternalIcon({ size = 14, className }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" className={className} aria-hidden>
      <path d="M5.5 2.5H2.5v9h9V8.5M8 2.5h3.5V6M11.3 2.7L6.5 7.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** Four-point sparkle: the brand mark and the seal's burst. */
export function SparkleIcon({ size = 16, className }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} aria-hidden>
      <path d="M8 0 C8.6 4.6 11.4 7.4 16 8 C11.4 8.6 8.6 11.4 8 16 C7.4 11.4 4.6 8.6 0 8 C4.6 7.4 7.4 4.6 8 0 Z" fill="currentColor" />
    </svg>
  );
}
