// Display formatting only. Nothing here feeds anything hashed or attested.

const SYMBOL: Record<string, string> = { USD: "$", INR: "₹" };

/** Integer minor units -> "$48,000.00", using integer arithmetic. */
export function money(minor: number | bigint | string, currency: string): string {
  let v = BigInt(minor);
  const neg = v < 0n;
  if (neg) v = -v;
  const whole = (v / 100n).toString();
  const cents = (v % 100n).toString().padStart(2, "0");
  const grouped = currency === "INR" ? groupIndian(whole) : whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${SYMBOL[currency] ?? `${currency} `}${grouped}.${cents}`;
}

function groupIndian(s: string): string {
  if (s.length <= 3) return s;
  const last3 = s.slice(-3);
  return `${s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}`;
}

/** "J7Fxnp…PW9U1e" for long base58 addresses and signatures. */
export function shortAddr(a: string, keep = 6): string {
  return a.length <= keep * 2 + 1 ? a : `${a.slice(0, keep)}…${a.slice(-keep)}`;
}

/** `query` comes from the server (explorerQuery): devnet, or a local validator's URL. */
export const explorerAddress = (a: string, query = "cluster=devnet") => `https://explorer.solana.com/address/${a}?${query}`;
export const explorerTx = (sig: string, query = "cluster=devnet") => `https://explorer.solana.com/tx/${sig}?${query}`;
