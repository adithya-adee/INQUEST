// RFC 8785 canonical JSON. Integers only: floats, NaN and Infinity are rejected
// so hashed bytes are identical on every platform (plan §3.5, gap 12).
import canonicalizeLib from "canonicalize";

const canonicalize = canonicalizeLib as unknown as (v: unknown) => string | undefined;

function assertIntegersOnly(value: unknown, path = "$"): void {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`canonical: non-integer or unsafe number at ${path}: ${value}`);
    }
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => assertIntegersOnly(v, `${path}[${i}]`));
  } else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) throw new Error(`canonical: undefined at ${path}.${k}`);
      assertIntegersOnly(v, `${path}.${k}`);
    }
  } else if (typeof value === "bigint") {
    throw new Error(`canonical: bigint not allowed at ${path}; use string or safe integer`);
  }
}

export function canonicalString(value: unknown): string {
  assertIntegersOnly(value);
  const s = canonicalize(value);
  if (s === undefined) throw new Error("canonical: value not serialisable");
  return s;
}

export function canonical(value: unknown): Buffer {
  return Buffer.from(canonicalString(value), "utf8");
}
