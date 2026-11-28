// Auditor checks over a GET /attestation response. Recomputes everything from
// the quote bytes and anchors the signature chain in roots the VERIFIER chose
// (ENCLAVE_TRUST_ROOTS); nothing the enclave claims about itself is trusted.
import { readFileSync } from "node:fs";
import { delimiter } from "node:path";
import { address, getAddressEncoder } from "@solana/kit";
import { fromHex, toHex } from "@inquest/publisher";
import { loadTrustRoots, verifyQuoteChain, type Check, type QeIdentity, type TrustRoot } from "./dcap.js";
import { bindingReportData, CODE_HASH_RE, PLATFORM_INTEL_TDX, type Attestation } from "./identity.js";
import { parseEventLog, replayRtmr3 } from "./eventlog.js";
import { docHash, gateMeasurement, parseTdxQuote, type TdxQuote } from "./quote.js";

/**
 * Optional expected values (lowercase hex). mrtd/rtmr0-2 pin the dstack OS
 * image; rtmr3 (48 B) or composeHash (32 B, checked via event-log replay) pin
 * the CODE. Registering an enclave requires a code pin.
 */
export interface ExpectedMeasurements {
  mrtd?: string | undefined;
  rtmr0?: string | undefined;
  rtmr1?: string | undefined;
  rtmr2?: string | undefined;
  rtmr3?: string | undefined;
  composeHash?: string | undefined;
}

export interface Register {
  name: "MRTD" | "RTMR0" | "RTMR1" | "RTMR2" | "RTMR3";
  hex: string;
  /** Expected value when pinned; undefined = not pinned. */
  expected?: string;
}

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
  registers?: Register[];
  /** True when RTMR3 or the compose hash was pinned (and, with ok, matched). */
  codePinned: boolean;
  /** compose-hash from the replayed event log, when it has exactly one. */
  composeHash?: string;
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
  opts: {
    trustRoots: readonly TrustRoot[];
    now?: Date;
    qeIdentities?: readonly QeIdentity[];
    expect?: ExpectedMeasurements;
  },
): VerifyReport {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail?: string) => {
    checks.push(detail === undefined ? { name, ok } : { name, ok, detail });
    return ok;
  };
  const codePinned = opts.expect?.rtmr3 !== undefined || opts.expect?.composeHash !== undefined;
  const done = (extra: Partial<VerifyReport> = {}): VerifyReport => ({
    ok: checks.every((c) => c.ok),
    codePinned,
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

  const chain = verifyQuoteChain(quote, opts.trustRoots, opts.now, opts.qeIdentities);
  checks.push(...chain.checks);

  add("TD is not in DEBUG mode (TDATTRIBUTES bit 0)", !quote.debug, toHex(quote.tdAttributes));
  const ex = opts.expect ?? {};
  const registers: Register[] = (
    [
      ["MRTD", quote.mrTd, ex.mrtd],
      ["RTMR0", quote.rtmr[0], ex.rtmr0],
      ["RTMR1", quote.rtmr[1], ex.rtmr1],
      ["RTMR2", quote.rtmr[2], ex.rtmr2],
      ["RTMR3", quote.rtmr[3], ex.rtmr3],
    ] as const
  ).map(([name, value, want]) => {
    const r: Register = { name, hex: toHex(value) };
    if (want !== undefined) {
      r.expected = want.toLowerCase();
      add(`${name} = expected value`, r.expected === r.hex, r.expected === r.hex ? undefined : `got ${r.hex}`);
    }
    return r;
  });

  if (pub && codeOk) {
    const expected = bindingReportData(pub, a.code_hash);
    add("report_data = SHA-512(domain || pubkey || code_hash)", eq(quote.reportData, expected));
  } else {
    add("report_data = SHA-512(domain || pubkey || code_hash)", false, "skipped: bad pubkey or code_hash");
  }
  add("report_data_hex matches the quote", eq(hex(a.report_data_hex), quote.reportData));
  const measurement = gateMeasurement(quote);
  add("measurement_hex = RTMR3", eq(hex(a.measurement_hex), measurement));

  // Event log: every RTMR3 event digest must match its contents and the log
  // must replay to the quote's RTMR3; then the compose-hash event is the code.
  let composeHash: string | undefined;
  try {
    const replay = replayRtmr3(parseEventLog(a.event_log));
    const replayOk =
      replay.badEvent === undefined && replay.rtmr3 === toHex(quote.rtmr[3]);
    add(
      "event log replays to RTMR3",
      replayOk,
      replay.badEvent !== undefined ? `event ${replay.badEvent} digest does not match its contents` : replayOk ? undefined : `replay ${replay.rtmr3}`,
    );
    if (replayOk && replay.composeHash !== undefined) composeHash = replay.composeHash;
    if (ex.composeHash !== undefined) {
      const want = ex.composeHash.toLowerCase();
      add(
        "compose-hash event = expected",
        replayOk && replay.composeHash === want,
        replay.composeHashEvents !== 1 ? `${replay.composeHashEvents} compose-hash events` : `got ${replay.composeHash}`,
      );
    }
  } catch (e) {
    add("event log replays to RTMR3", false, (e as Error).message);
    if (ex.composeHash !== undefined) add("compose-hash event = expected", false, "event log unusable");
  }
  const dh = docHash(raw!);
  add("doc_hash_hex = SHA-256(quote)", eq(hex(a.doc_hash_hex), dh));
  if (chain.trustRoot) {
    add(
      "trust_root_fingerprint matches the chain root",
      a.trust_root_fingerprint === chain.trustRoot.fingerprint,
      String(a.trust_root_fingerprint),
    );
  }

  return done({ quote, measurement, docHash: dh, registers, ...(composeHash ? { composeHash } : {}), ...(chain.trustRoot ? { trustRoot: chain.trustRoot } : {}) });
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
