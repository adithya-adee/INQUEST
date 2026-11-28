// Auditor checks over a GET /attestation response. Recomputes everything from
// the quote bytes and anchors the signature chain in roots the VERIFIER chose
// (ENCLAVE_TRUST_ROOTS); nothing the enclave claims about itself is trusted.
import { readFileSync } from "node:fs";
import { delimiter } from "node:path";
import { address, getAddressEncoder } from "@solana/kit";
import { fromHex, toHex } from "@inquest/publisher";
import { loadTrustRoots, verifyQuoteChain, type Check, type TrustRoot } from "./dcap.js";
import { bindingReportData, CODE_HASH_RE, PLATFORM_INTEL_TDX, type Attestation } from "./identity.js";
import { docHash, gateMeasurement, parseTdxQuote, type TdxQuote } from "./quote.js";

export interface VerifyReport {
  ok: boolean;
  checks: Check[];
  /** The configured root the chain ended at, when it ended at one. */
  trustRoot?: TrustRoot;
  pubkey: string;
  codeHash: string;
  quote?: TdxQuote;
  measurement?: Uint8Array;
  docHash?: Uint8Array;
}

function hex(v: unknown): Uint8Array | null {
  try {
    return typeof v === "string" ? fromHex(v) : null;
  } catch {
    return null;
  }
}

const eq = (a: Uint8Array | null, b: Uint8Array) => a !== null && toHex(a) === toHex(b);

export function verifyAttestation(
  a: Attestation,
  opts: { trustRoots: readonly TrustRoot[]; now?: Date },
): VerifyReport {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail?: string) => {
    checks.push(detail === undefined ? { name, ok } : { name, ok, detail });
    return ok;
  };
  const done = (extra: Partial<VerifyReport> = {}): VerifyReport => ({
    ok: checks.every((c) => c.ok),
    checks,
    pubkey: a.pubkey,
    codeHash: a.code_hash,
    ...extra,
  });

  add("platform is Intel TDX (5)", a.platform === PLATFORM_INTEL_TDX, String(a.platform));
  const codeOk = add("code_hash is a 40-hex commit", typeof a.code_hash === "string" && CODE_HASH_RE.test(a.code_hash));
  let pub: Uint8Array | null = null;
  try {
    pub = new Uint8Array(getAddressEncoder().encode(address(a.pubkey)));
  } catch {
    /* reported below */
  }
  add("pubkey is a base58 Ed25519 key", pub !== null);

  const raw = hex(a.quote_hex);
  let quote: TdxQuote;
  try {
    if (!raw) throw new Error("quote_hex is not lowercase hex");
    quote = parseTdxQuote(raw);
    add("quote parses as TDX v4 (ECDSA P-256)", true);
  } catch (e) {
    add("quote parses as TDX v4 (ECDSA P-256)", false, (e as Error).message);
    return done();
  }

  const chain = verifyQuoteChain(quote, opts.trustRoots, opts.now);
  checks.push(...chain.checks);

  if (pub && codeOk) {
    const expected = bindingReportData(pub, a.code_hash);
    add("report_data = SHA-512(domain || pubkey || code_hash)", eq(quote.reportData, expected));
  } else {
    add("report_data = SHA-512(domain || pubkey || code_hash)", false, "skipped: bad pubkey or code_hash");
  }
  add("report_data_hex matches the quote", eq(hex(a.report_data_hex), quote.reportData));
  const measurement = gateMeasurement(quote);
  add("measurement_hex = RTMR3", eq(hex(a.measurement_hex), measurement));
  const dh = docHash(raw!);
  add("doc_hash_hex = SHA-256(quote)", eq(hex(a.doc_hash_hex), dh));
  if (chain.trustRoot) {
    add(
      "trust_root_fingerprint matches the chain root",
      a.trust_root_fingerprint === chain.trustRoot.fingerprint,
      String(a.trust_root_fingerprint),
    );
  }

  return done({ quote, measurement, docHash: dh, ...(chain.trustRoot ? { trustRoot: chain.trustRoot } : {}) });
}

/** Trust roots from PEM file paths (separated by the OS path delimiter or commas). */
export function trustRootsFromPaths(spec: string): TrustRoot[] {
  const paths = spec
    .split(new RegExp(`[${delimiter},]`))
    .map((p) => p.trim())
    .filter(Boolean);
  if (paths.length === 0) throw new Error("no trust root paths given");
  return paths.flatMap((p) => loadTrustRoots(readFileSync(p, "utf8")));
}
