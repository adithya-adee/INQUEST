// Auditor checks over a GET /attestation response. Recomputes everything from
// the quote bytes; nothing the enclave claims about itself is trusted as-is.
import { address, getAddressEncoder } from "@solana/kit";
import { fromHex, toHex } from "@inquest/publisher";
import { bindingReportData, PLATFORM_INTEL_TDX, assertCodeHash, type Attestation } from "./identity.js";
import { docHash, gateMeasurement, parseTdxQuote, quoteSignatureValid, type TdxQuote } from "./quote.js";

export interface Verified {
  pubkey: string;
  codeHash: string;
  quote: TdxQuote;
  measurement: Uint8Array;
  docHash: Uint8Array;
  /** ECDSA quote signature against the embedded attestation key (NOT full DCAP). */
  signatureValid: boolean;
}

export class VerifyError extends Error {
  override name = "VerifyError";
}

function hexField(name: string, v: unknown): Uint8Array {
  if (typeof v !== "string") throw new VerifyError(`${name} missing`);
  try {
    return fromHex(v);
  } catch {
    throw new VerifyError(`${name} is not lowercase hex`);
  }
}

export function verifyAttestation(a: Attestation): Verified {
  if (a.platform !== PLATFORM_INTEL_TDX) throw new VerifyError(`platform ${String(a.platform)} is not Intel TDX (5)`);
  try {
    assertCodeHash(a.code_hash);
  } catch (e) {
    throw new VerifyError((e as Error).message);
  }
  let pub: Uint8Array;
  try {
    pub = new Uint8Array(getAddressEncoder().encode(address(a.pubkey)));
  } catch {
    throw new VerifyError(`pubkey ${JSON.stringify(a.pubkey)} is not a base58 Ed25519 address`);
  }

  const raw = hexField("quote_hex", a.quote_hex);
  const quote = parseTdxQuote(raw);
  const expected = bindingReportData(pub, a.code_hash);
  if (toHex(quote.reportData) !== toHex(expected)) {
    throw new VerifyError("quote report_data != SHA-512(domain || pubkey || code_hash): key or code_hash not bound by this quote");
  }
  if (toHex(hexField("report_data_hex", a.report_data_hex)) !== toHex(expected)) {
    throw new VerifyError("report_data_hex does not match the quote");
  }
  const measurement = gateMeasurement(quote);
  if (toHex(hexField("measurement_hex", a.measurement_hex)) !== toHex(measurement)) {
    throw new VerifyError("measurement_hex != RTMR3 of the quote");
  }
  const dh = docHash(raw);
  if (toHex(hexField("doc_hash_hex", a.doc_hash_hex)) !== toHex(dh)) {
    throw new VerifyError("doc_hash_hex != SHA-256(quote)");
  }
  return {
    pubkey: a.pubkey,
    codeHash: a.code_hash,
    quote,
    measurement,
    docHash: dh,
    signatureValid: quoteSignatureValid(quote),
  };
}
