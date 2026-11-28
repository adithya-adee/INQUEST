// Intel TDX ECDSA quote, version 4: just enough to read the measurements and
// report_data, with strict length/offset checks.
//
// Layout (Intel TDX DCAP Quote Generation Library & Quote Verification Library,
// "Quote Format" appendix, rev 0.9; mirrored in dcap-qvl `quote.rs` and in
// dstack `dstack-attest/src/attestation.rs` TDX_QUOTE_REPORT_DATA_RANGE = 568..632):
//   https://download.01.org/intel-sgx/latest/dcap-latest/linux/docs/Intel_TDX_DCAP_Quoting_Library_API.pdf
//   https://github.com/Phala-Network/dcap-qvl/blob/master/src/quote.rs
//
//   Header (48 B)
//     0   u16  version             = 4
//     2   u16  attestation_key_type = 2 (ECDSA-256-with-P-256)
//     4   u32  tee_type            = 0x81 (TDX)
//     8   u16  qe_svn, 10 u16 pce_svn
//     12  16B  qe_vendor_id, 28 20B user_data
//   TD report body, TD 1.0 (584 B, offset 48)
//     48  16B  tee_tcb_svn
//     64  48B  mr_seam          112 48B mr_signer_seam
//     160 8B   seam_attributes  168 8B  td_attributes   176 8B xfam
//     184 48B  MRTD
//     232 48B  mr_config_id     280 48B mr_owner        328 48B mr_owner_config
//     376 48B  RTMR0  424 RTMR1  472 RTMR2  520 RTMR3
//     568 64B  report_data
//   632 u32   signature_data_len (LE)
//   636 ...   signature data: 64B ECDSA sig (r||s) over bytes [0, 632),
//             64B attestation public key (P-256 x||y), certification data
//             (u16 type = 6 → QE report + QE sig + QE auth + PCK cert chain,
//             u32 size, then that many bytes)
//   then      zero padding only (dstack returns the configfs-tsm buffer)
import { createHash, createPublicKey, verify } from "node:crypto";

export const QUOTE_VERSION_4 = 4;
export const ATT_KEY_ECDSA_P256 = 2;
export const TEE_TYPE_TDX = 0x81;

export const HEADER_LEN = 48;
export const TD10_BODY_LEN = 584;
export const SIGNED_LEN = HEADER_LEN + TD10_BODY_LEN; // 632
export const SIG_LEN_OFFSET = SIGNED_LEN;
export const SIG_DATA_OFFSET = SIGNED_LEN + 4; // 636
/** ECDSA sig (64) + attestation key (64) + cert data type (2) + cert data size (4). */
export const MIN_SIG_DATA_LEN = 64 + 64 + 2 + 4;

export const OFFSETS = {
  /** TD report body offset 120: TDATTRIBUTES (8 B, LE); bit 0 = DEBUG. */
  tdAttributes: 168,
  mrTd: 184,
  rtmr0: 376,
  rtmr1: 424,
  rtmr2: 472,
  rtmr3: 520,
  reportData: 568,
} as const;

export const MR_LEN = 48;
export const REPORT_DATA_LEN = 64;

export class QuoteError extends Error {
  override name = "QuoteError";
}

export interface TdxQuote {
  version: number;
  attestationKeyType: number;
  teeType: number;
  tdAttributes: Uint8Array;
  /** TDATTRIBUTES.DEBUG (bit 0): the host can read and modify TD memory. */
  debug: boolean;
  mrTd: Uint8Array;
  rtmr: readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  reportData: Uint8Array;
  /** Header || TD report body: the bytes the attestation key signs. */
  signed: Uint8Array;
  signatureData: Uint8Array;
  /** Zero bytes after the signature data (dstack's quote buffer padding). */
  padding: number;
  /** u16 certification data type (6 = QE report certification data). */
  certDataType: number;
  raw: Uint8Array;
}

function u16(b: Uint8Array, o: number): number {
  return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(o, true);
}
function u32(b: Uint8Array, o: number): number {
  return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(o, true);
}

export function parseTdxQuote(raw: Uint8Array): TdxQuote {
  if (raw.length < SIG_DATA_OFFSET + MIN_SIG_DATA_LEN) {
    throw new QuoteError(`quote too short: ${raw.length} bytes, need at least ${SIG_DATA_OFFSET + MIN_SIG_DATA_LEN}`);
  }
  const version = u16(raw, 0);
  if (version !== QUOTE_VERSION_4) throw new QuoteError(`unsupported quote version ${version}, expected 4`);
  const attestationKeyType = u16(raw, 2);
  if (attestationKeyType !== ATT_KEY_ECDSA_P256) {
    throw new QuoteError(`unsupported attestation key type ${attestationKeyType}, expected 2 (ECDSA P-256)`);
  }
  const teeType = u32(raw, 4);
  if (teeType !== TEE_TYPE_TDX) throw new QuoteError(`not a TDX quote: tee_type 0x${teeType.toString(16)}`);

  const sigLen = u32(raw, SIG_LEN_OFFSET);
  if (sigLen < MIN_SIG_DATA_LEN) throw new QuoteError(`signature data too short: ${sigLen}`);
  const end = SIG_DATA_OFFSET + sigLen;
  if (end > raw.length) {
    throw new QuoteError(`quote truncated: ${raw.length} bytes < ${SIG_DATA_OFFSET} + signature_data_len ${sigLen}`);
  }
  // dstack hands back the configfs-tsm buffer, which may be zero-padded past
  // the signature data. Zero padding is tolerated; anything else is not.
  if (raw.subarray(end).some((b) => b !== 0)) {
    throw new QuoteError(`non-zero trailing bytes after signature data (offset ${end})`);
  }
  const signatureData = raw.slice(SIG_DATA_OFFSET, end);
  const certDataType = u16(signatureData, 128);
  const certDataLen = u32(signatureData, 130);
  if (MIN_SIG_DATA_LEN + certDataLen !== signatureData.length) {
    throw new QuoteError(`certification data length ${certDataLen} does not fill signature data (${sigLen})`);
  }

  const mr = (o: number) => raw.slice(o, o + MR_LEN);
  return {
    version,
    attestationKeyType,
    teeType,
    tdAttributes: raw.slice(OFFSETS.tdAttributes, OFFSETS.tdAttributes + 8),
    debug: ((raw[OFFSETS.tdAttributes] ?? 0) & 1) === 1,
    mrTd: mr(OFFSETS.mrTd),
    rtmr: [mr(OFFSETS.rtmr0), mr(OFFSETS.rtmr1), mr(OFFSETS.rtmr2), mr(OFFSETS.rtmr3)],
    reportData: raw.slice(OFFSETS.reportData, OFFSETS.reportData + REPORT_DATA_LEN),
    signed: raw.slice(0, SIGNED_LEN),
    signatureData,
    padding: raw.length - end,
    certDataType,
    raw,
  };
}

/**
 * Measurement the gate pins (EnclaveRecord.measurement): RTMR3, where dstack
 * extends the app's compose hash, app id, instance id and key provider.
 */
export function gateMeasurement(q: TdxQuote): Uint8Array {
  return q.rtmr[3];
}

/** doc_hash for register_enclave: SHA-256 over the raw quote bytes. */
export function docHash(raw: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(raw).digest());
}

/**
 * Checks ONLY the quote's ECDSA signature against the attestation key embedded
 * in the quote itself. A pass does not prove Intel hardware (that needs the QE
 * report signature and the PCK chain to Intel's root, i.e. full DCAP
 * verification); a failure proves the quote was not produced as-is by a TD,
 * which is what a simulator quote with patched report_data looks like.
 */
export function quoteSignatureValid(q: TdxQuote): boolean {
  const sig = q.signatureData.subarray(0, 64);
  const key = q.signatureData.subarray(64, 128);
  try {
    const pub = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: Buffer.from(key.subarray(0, 32)).toString("base64url"),
        y: Buffer.from(key.subarray(32, 64)).toString("base64url"),
      },
      format: "jwk",
    });
    return verify("sha256", q.signed, { key: pub, dsaEncoding: "ieee-p1363" }, sig);
  } catch {
    return false;
  }
}

// ---- Certification data (DCAP v4, type 6) -----------------------------------
//   signature data:
//     0    64B  quote signature (ECDSA P-256 r||s over header||body)
//     64   64B  attestation public key (P-256 x||y)
//     128  u16  certification data type = 6 (QE report certification data)
//     130  u32  size, then:
//            384B  QE report (SGX REPORT body; report_data at 320)
//            64B   QE report signature (ECDSA P-256 r||s by the PCK key)
//            u16   QE auth data length, then QE auth data
//            u16   certification data type = 5 (PCK cert chain, PEM)
//            u32   size, then the PEM chain: PCK leaf, intermediate CA(s), root
// QE report report_data = SHA-256(attestation key || QE auth data) || 32 zero bytes.

export const CERT_TYPE_PCK_CHAIN = 5;
export const CERT_TYPE_QE_REPORT = 6;
export const QE_REPORT_LEN = 384;
export const QE_REPORT_DATA_OFFSET = 320;
/** SGX report body: ATTRIBUTES at 48 (16 B; flags bit 1 = DEBUG), MRSIGNER at 128 (32 B), ISVPRODID at 256 (u16). */
export const QE_ATTRIBUTES_OFFSET = 48;
export const QE_MRSIGNER_OFFSET = 128;
export const QE_ISVPRODID_OFFSET = 256;

export interface QeCertData {
  quoteSignature: Uint8Array;
  attestationKey: Uint8Array;
  qeReport: Uint8Array;
  qeReportSignature: Uint8Array;
  qeAuthData: Uint8Array;
  pckCertType: number;
  pckChainPem: string;
}

export function parseQeCertData(q: TdxQuote): QeCertData {
  const s = q.signatureData;
  if (q.certDataType !== CERT_TYPE_QE_REPORT) {
    throw new QuoteError(`certification data type ${q.certDataType}, expected 6 (QE report)`);
  }
  const inner = s.subarray(MIN_SIG_DATA_LEN);
  let o = 0;
  const need = (n: number, what: string) => {
    if (o + n > inner.length) throw new QuoteError(`QE certification data truncated at ${what}`);
  };
  need(QE_REPORT_LEN + 64 + 2, "QE report");
  const qeReport = inner.slice(o, (o += QE_REPORT_LEN));
  const qeReportSignature = inner.slice(o, (o += 64));
  const authLen = u16(inner, o);
  o += 2;
  need(authLen, "QE auth data");
  const qeAuthData = inner.slice(o, (o += authLen));
  need(6, "PCK cert data header");
  const pckCertType = u16(inner, o);
  const pckLen = u32(inner, o + 2);
  o += 6;
  if (pckCertType !== CERT_TYPE_PCK_CHAIN) throw new QuoteError(`PCK cert data type ${pckCertType}, expected 5 (PEM chain)`);
  if (o + pckLen !== inner.length) throw new QuoteError("PCK cert chain length does not fill the certification data");
  const pckChainPem = Buffer.from(inner.subarray(o, o + pckLen)).toString("utf8").replace(/\0+$/, "");
  return {
    quoteSignature: s.slice(0, 64),
    attestationKey: s.slice(64, 128),
    qeReport,
    qeReportSignature,
    qeAuthData,
    pckCertType,
    pckChainPem,
  };
}
