// Enclave identity: a signing key derived inside the TEE and a TDX quote that
// binds its public key and the code_hash to the measured app.
//
//   seed        = dstack GetKey("inquest/publisher/v1", "signing", "ed25519").key   (32 B)
//   signer      = Ed25519 key pair from seed (kit KeyPairSigner)
//   report_data = SHA-512("inquest:enclave:v1" || pubkey(32) || utf8(code_hash))   (64 B)
//   quote       = dstack GetQuote(report_data)
//                 (+ local Quoting Service signature when running on the simulator)
import { createHash } from "node:crypto";
import {
  createKeyPairSignerFromPrivateKeyBytes,
  getAddressEncoder,
  type KeyPairSigner,
} from "@solana/kit";
import { fromHex, toHex } from "@inquest/publisher";
import { chainRootFingerprint } from "./dcap.js";
import type { QuoteSigner } from "./qe-client.js";
import { SIGNED_LEN, docHash, gateMeasurement, parseTdxQuote, type TdxQuote } from "./quote.js";

export const DERIVATION_PATH = "inquest/publisher/v1";
export const DERIVATION_PURPOSE = "signing";
export const DERIVATION_ALGORITHM = "ed25519";
export const BINDING_DOMAIN = "inquest:enclave:v1";
/** EnclaveRecord.platform for Intel TDX (contract §15). */
export const PLATFORM_INTEL_TDX = 5;
export const CODE_HASH_RE = /^[0-9a-f]{40}$/;

/** The two dstack v0 calls the enclave makes (DstackClientV0 satisfies this). */
export interface DstackLike {
  getKey(path: string, purpose: string, algorithm: string): Promise<{ key: Uint8Array }>;
  getQuote(reportData: Uint8Array): Promise<{ quote: string; event_log: string }>;
}

export function assertCodeHash(codeHash: string): void {
  if (!CODE_HASH_RE.test(codeHash)) {
    throw new Error(`INQUEST_CODE_HASH must be 40 lowercase hex chars (git commit), got ${JSON.stringify(codeHash)}`);
  }
}

export function bindingReportData(pubkey: Uint8Array, codeHash: string): Uint8Array {
  if (pubkey.length !== 32) throw new Error(`pubkey must be 32 bytes, got ${pubkey.length}`);
  assertCodeHash(codeHash);
  const h = createHash("sha512");
  h.update(BINDING_DOMAIN, "utf8");
  h.update(pubkey);
  h.update(codeHash, "utf8");
  return new Uint8Array(h.digest());
}

export async function signerFromSeed(seed: Uint8Array): Promise<KeyPairSigner> {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) {
    throw new Error(`dstack key must be a 32-byte Ed25519 seed, got ${seed instanceof Uint8Array ? seed.length : typeof seed} bytes`);
  }
  // Non-extractable: the private key never leaves WebCrypto.
  return createKeyPairSignerFromPrivateKeyBytes(seed, false);
}

export function pubkeyBytes(signer: KeyPairSigner): Uint8Array {
  return new Uint8Array(getAddressEncoder().encode(signer.address));
}

export interface Attestation {
  pubkey: string;
  code_hash: string;
  report_data_hex: string;
  quote_hex: string;
  /** dstack's event log, verbatim (a JSON string; replay it to RTMR3). */
  event_log: string;
  measurement_hex: string;
  doc_hash_hex: string;
  platform: typeof PLATFORM_INTEL_TDX;
  /** sha256 of the last certificate in the quote's PCK chain (a claim; verifiers use their own roots). */
  trust_root_fingerprint: string | null;
}

export interface EnclaveIdentity {
  signer: KeyPairSigner;
  quote: TdxQuote;
  attestation: Attestation;
}

function stripHex(s: string): string {
  return s.startsWith("0x") ? s.slice(2) : s;
}

export async function createIdentity(
  dstack: DstackLike,
  codeHash: string,
  opts: { qe?: QuoteSigner | undefined } = {},
): Promise<EnclaveIdentity> {
  assertCodeHash(codeHash);
  const { key } = await dstack.getKey(DERIVATION_PATH, DERIVATION_PURPOSE, DERIVATION_ALGORITHM);
  const signer = await signerFromSeed(key);
  const reportData = bindingReportData(pubkeyBytes(signer), codeHash);

  const res = await dstack.getQuote(reportData);
  const dstackQuote = fromHex(stripHex(res.quote).toLowerCase());
  const raw = opts.qe ? await opts.qe.sign(dstackQuote) : dstackQuote;
  if (toHex(raw.subarray(0, SIGNED_LEN)) !== toHex(dstackQuote.subarray(0, SIGNED_LEN))) {
    throw new Error("quoting service changed the quote header or TD report body");
  }
  const quote = parseTdxQuote(raw);
  if (toHex(quote.reportData) !== toHex(reportData)) {
    throw new Error("dstack returned a quote whose report_data is not the requested binding");
  }
  return {
    signer,
    quote,
    attestation: {
      pubkey: signer.address,
      code_hash: codeHash,
      report_data_hex: toHex(reportData),
      quote_hex: toHex(raw),
      event_log: res.event_log,
      measurement_hex: toHex(gateMeasurement(quote)),
      doc_hash_hex: toHex(docHash(raw)),
      platform: PLATFORM_INTEL_TDX,
      trust_root_fingerprint: chainRootFingerprint(quote),
    },
  };
}
