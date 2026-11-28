// Local quoting enclave emulation: turn the dstack simulator's quote into a
// complete, signed TDX v4 quote. Header and TD report body (MRTD, RTMR0-3,
// report_data) are copied unchanged; the signature data is rebuilt with the
// dev attestation key, a QE report certifying that key (signed by the dev
// PCK key) and the dev PEM chain. See quote.ts for the byte layout.
import { createHash, createPublicKey, sign, type KeyObject } from "node:crypto";
import { concatBytes, u32 } from "@inquest/publisher";
import {
  ATT_KEY_ECDSA_P256,
  CERT_TYPE_PCK_CHAIN,
  CERT_TYPE_QE_REPORT,
  QE_ISVPRODID_OFFSET,
  QE_MRSIGNER_OFFSET,
  QE_REPORT_DATA_OFFSET,
  QE_REPORT_LEN,
  QUOTE_VERSION_4,
  QuoteError,
  SIGNED_LEN,
  TEE_TYPE_TDX,
} from "../quote.js";
import { chainPem, type DevPki } from "./pki.js";

/** QE report MRENCLAVE for the dev QE (offset 64 of the SGX report body). */
export const DEV_QE_MRENCLAVE = createHash("sha256").update("inquest:dev-qe:v1").digest();
/** QE report MRSIGNER (offset 128) and ISVPRODID (offset 256) of the dev QE; see dcap.ts DEV_QE_IDENTITY. */
export const DEV_QE_MRSIGNER = createHash("sha256").update("inquest:dev-qe:signer:v1").digest();
export const DEV_QE_ISVPRODID = 2;
/** Fixed 32-byte QE authentication data. */
export const DEV_QE_AUTH_DATA = createHash("sha256").update("inquest:dev-qe:auth:v1").digest();

function u16(n: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n, true);
  return b;
}

export function rawP256(key: KeyObject): Uint8Array {
  const jwk = createPublicKey(key).export({ format: "jwk" });
  return concatBytes([Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
}

const p1363 = (data: Uint8Array, key: KeyObject) => new Uint8Array(sign("sha256", data, { key, dsaEncoding: "ieee-p1363" }));

/** Check the input is a TDX v4 ECDSA quote (or at least its 632-byte header||body). */
export function headerAndBody(input: Uint8Array): Uint8Array {
  if (input.length < SIGNED_LEN) throw new QuoteError(`need at least ${SIGNED_LEN} bytes (header + TD report body), got ${input.length}`);
  const dv = new DataView(input.buffer, input.byteOffset, input.byteLength);
  if (dv.getUint16(0, true) !== QUOTE_VERSION_4) throw new QuoteError("not a v4 quote");
  if (dv.getUint16(2, true) !== ATT_KEY_ECDSA_P256) throw new QuoteError("attestation key type is not ECDSA P-256");
  if (dv.getUint32(4, true) !== TEE_TYPE_TDX) throw new QuoteError("not a TDX quote");
  return input.slice(0, SIGNED_LEN);
}

export function signQuote(pki: DevPki, input: Uint8Array): Uint8Array {
  const signed = headerAndBody(input);
  const attKey = rawP256(pki.attestationKey);

  const qeReport = new Uint8Array(QE_REPORT_LEN);
  qeReport.set(DEV_QE_MRENCLAVE, 64);
  qeReport.set(DEV_QE_MRSIGNER, QE_MRSIGNER_OFFSET);
  new DataView(qeReport.buffer).setUint16(QE_ISVPRODID_OFFSET, DEV_QE_ISVPRODID, true);
  qeReport.set(createHash("sha256").update(attKey).update(DEV_QE_AUTH_DATA).digest(), QE_REPORT_DATA_OFFSET);

  const pem = Buffer.from(chainPem(pki), "utf8");
  const inner = concatBytes([
    qeReport,
    p1363(qeReport, pki.pck.key),
    u16(DEV_QE_AUTH_DATA.length),
    DEV_QE_AUTH_DATA,
    u16(CERT_TYPE_PCK_CHAIN),
    u32(pem.length),
    pem,
  ]);
  const sigData = concatBytes([p1363(signed, pki.attestationKey), attKey, u16(CERT_TYPE_QE_REPORT), u32(inner.length), inner]);
  return concatBytes([signed, u32(sigData.length), sigData]);
}
