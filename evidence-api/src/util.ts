// Dates as UTC calendar days; money as integer paise. No floats anywhere.
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDate(s: string | undefined): number | null {
  const m = s?.trim().match(DATE_RE);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return t / 1000;
}

export const toDateStr = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);

export const daysBefore = (unix: number, days: number) => unix - days * 86_400;

/** Same calendar day N months earlier (clamped to month end). */
export function monthsBefore(unix: number, months: number): number {
  const d = new Date(unix * 1000);
  const y = d.getUTCFullYear(), mo = d.getUTCMonth() - months, day = d.getUTCDate();
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return Date.UTC(y, mo, Math.min(day, last)) / 1000;
}

/** "INR 15,000,000.00" -> 1500000000 paise. */
export const parseInrMinor = (s: string | undefined): number | null => parseMinor(s, "INR");

/** "<CUR> 1,234.56" -> integer minor units (2 decimals). The currency code must match. */
export function parseMinor(s: string | undefined, currency: string): number | null {
  if (!/^[A-Z]{3}$/.test(currency)) return null;
  const m = s?.trim().match(new RegExp(`^${currency}\\s+([\\d,]+)(?:\\.(\\d{2}))?$`));
  if (!m) return null;
  const rupees = m[1].replace(/,/g, "");
  if (!/^\d+$/.test(rupees)) return null;
  const v = Number(rupees) * 100 + Number(m[2] ?? "0");
  return Number.isSafeInteger(v) ? v : null;
}

export function normaliseName(s: string | undefined): string | null {
  if (!s?.trim()) return null;
  return s
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\bPRIVATE\b/g, "PVT")
    .replace(/\bLIMITED\b/g, "LTD")
    .replace(/\s+/g, " ")
    .trim();
}

export const normaliseId = (s: string | undefined) => (s?.trim() ? s.trim().toUpperCase() : null);
