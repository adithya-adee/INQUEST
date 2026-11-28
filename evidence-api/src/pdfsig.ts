// PDF digital signatures for check C08 (plan v3.2 T1, "PDF signature valid (PAdES)").
//
// For every signature dictionary in a PDF (/ByteRange [a b c d] + /Contents <hex>, SubFilter
// adbe.pkcs7.detached or ETSI.CAdES.detached) this verifies, in order:
//   1. ByteRange covers the whole file except exactly the /Contents hex string. Bytes after the
//      signed ranges (an incremental update or anything appended) = modified after signing.
//   2. CMS SignedData parses, is detached, has exactly one signer and signed attributes.
//   3. messageDigest equals SHA-256/384/512 (per the signer's digestAlgorithm) over the ranges.
//   4. The signature over the signed attributes verifies with the signer certificate's key
//      (RSA PKCS#1 v1.5 / PSS >= 2048 bits, ECDSA P-256 / P-384).
//   5. The chain from the embedded certificates reaches a root in the trust list, every
//      certificate on it is valid at `as_of` (never the wall clock), issuing certificates are CAs,
//      and the signer has digitalSignature or nonRepudiation keyUsage when keyUsage is present.
// Parsing is bounded (size caps, no regex over the file) and nothing here throws: each signature
// yields a SignatureResult. Pure and synchronous (node:crypto), so results are deterministic.
import { X509Certificate, constants, createHash, createPublicKey, verify as cryptoVerify, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";

export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const MAX_SIGNATURES = 8;
export const MAX_CMS_BYTES = 64 * 1024;
const MAX_SIG_DICT_BYTES = 16 * 1024; // signature dictionary text, excluding /Contents
const MAX_CERTS = 16;
const MAX_CHAIN = 6;
const MAX_TRUST_FILE_BYTES = 1024 * 1024;

export interface SignatureResult {
  valid: boolean;
  /** "ok" when valid, otherwise why not. */
  reason: string;
  /** Subject CN of the signer certificate, when it could be identified. */
  signer_cn: string | null;
  sub_filter: string | null;
}

interface Cert { cert: pkijs.Certificate; der: Buffer; x509: X509Certificate; cn: string }
export interface TrustList { source: string; roots: readonly Cert[] }

const OID = {
  signedData: "1.2.840.113549.1.7.2",
  data: "1.2.840.113549.1.7.1",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  rsaEncryption: "1.2.840.113549.1.1.1",
  rsaPss: "1.2.840.113549.1.1.10",
  mgf1: "1.2.840.113549.1.1.8",
  ecPublicKey: "1.2.840.10045.2.1",
  cn: "2.5.4.3",
  keyUsage: "2.5.29.15",
  basicConstraints: "2.5.29.19",
  subjectKeyId: "2.5.29.14",
};
const DIGESTS: Record<string, string> = {
  "2.16.840.1.101.3.4.2.1": "sha256",
  "2.16.840.1.101.3.4.2.2": "sha384",
  "2.16.840.1.101.3.4.2.3": "sha512",
};
const RSA_PKCS1: Record<string, string> = {
  "1.2.840.113549.1.1.11": "sha256",
  "1.2.840.113549.1.1.12": "sha384",
  "1.2.840.113549.1.1.13": "sha512",
};
const ECDSA: Record<string, string> = {
  "1.2.840.10045.4.3.2": "sha256",
  "1.2.840.10045.4.3.3": "sha384",
  "1.2.840.10045.4.3.4": "sha512",
};
const SUB_FILTERS = new Set(["adbe.pkcs7.detached", "ETSI.CAdES.detached"]);
const EC_CURVES = new Set(["prime256v1", "secp384r1"]);
const KU_DIGITAL_SIGNATURE = 0x80, KU_NON_REPUDIATION = 0x40, KU_KEY_CERT_SIGN = 0x04;

class Invalid extends Error { cn: string | null = null; }
const fail = (reason: string): never => { throw new Invalid(reason); };

// ---- trust list -------------------------------------------------------------------------------

function parseCert(der: Uint8Array): Cert {
  const a = asn1js.fromBER(der);
  if (a.offset === -1) fail("certificate is not valid DER");
  const cert = new pkijs.Certificate({ schema: a.result });
  const buf = Buffer.from(der);
  return { cert, der: buf, x509: new X509Certificate(buf), cn: commonName(cert.subject) };
}

/** Parse a PEM bundle of trusted root certificates. Throws on anything that is not a certificate. */
export function parseTrustRoots(pem: string, source = "inline"): TrustList {
  const roots: Cert[] = [];
  const BEGIN = "-----BEGIN CERTIFICATE-----", END = "-----END CERTIFICATE-----";
  let at = 0;
  for (;;) {
    const b = pem.indexOf(BEGIN, at);
    if (b === -1) break;
    const e = pem.indexOf(END, b);
    if (e === -1) throw new Error(`${source}: unterminated PEM certificate`);
    const body = pem.slice(b + BEGIN.length, e).replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) throw new Error(`${source}: bad base64 in PEM certificate`);
    try { roots.push(parseCert(Buffer.from(body, "base64"))); }
    catch (err) { throw new Error(`${source}: certificate ${roots.length + 1} does not parse: ${(err as Error).message}`); }
    at = e + END.length;
  }
  return { source, roots };
}

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
/**
 * The trust list is part of the code: it is COMMITTED and loaded only from this path, so code_hash
 * covers it and "same pack + secret + code_hash => identical report" holds. There is deliberately no
 * env override (it would change verdicts without changing code_hash). Changing trusted issuers means
 * committing a new roots.pem. Today it is the synthetic TEST ONLY root; production commits the real
 * issuers' CAs. Tests inject their own list through ingest()'s `trust` parameter.
 */
export const DEFAULT_TRUST_ROOTS = "fixtures/trust/roots.pem";

/** Load the PEM bundle at `path` (relative paths resolve against the repo root). Throws if unreadable. */
export function loadTrustList(path: string): TrustList {
  const abs = isAbsolute(path) ? path : resolve(REPO_ROOT, path);
  const raw = readFileSync(abs);
  if (raw.length > MAX_TRUST_FILE_BYTES) throw new Error(`${path}: trust list larger than ${MAX_TRUST_FILE_BYTES} bytes`);
  return parseTrustRoots(raw.toString("utf8"), path);
}

let cached: TrustList | undefined;
/**
 * The committed trust list (DEFAULT_TRUST_ROOTS), loaded once. Throws if it is missing or unreadable:
 * silently trusting nothing would also change verdicts without changing code_hash.
 */
export function defaultTrustList(): TrustList {
  if (!cached) {
    try {
      cached = loadTrustList(DEFAULT_TRUST_ROOTS);
    } catch (e) {
      throw new Error(
        `committed C08 trust list ${DEFAULT_TRUST_ROOTS} could not be loaded; it is part of the code (code_hash): ${(e as Error).message}`,
        { cause: e },
      );
    }
  }
  return cached;
}

// ---- PDF structure ----------------------------------------------------------------------------

const isWs = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00;
const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
const isHex = (c: number) => isDigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);

/** Parse `[ a b c d ]` right after /ByteRange. Returns null if it is not exactly four integers. */
function parseByteRange(buf: Buffer, at: number): number[] | null {
  const end = Math.min(buf.length, at + 128);
  let i = at;
  while (i < end && isWs(buf[i])) i++;
  if (buf[i] !== 0x5b) return null; // [
  i++;
  const nums: number[] = [];
  for (;;) {
    while (i < end && isWs(buf[i])) i++;
    if (i >= end) return null;
    if (buf[i] === 0x5d) break; // ]
    let j = i;
    while (j < end && isDigit(buf[j]) && j - i < 11) j++;
    if (j === i || (j < end && !isWs(buf[j]) && buf[j] !== 0x5d)) return null;
    nums.push(Number(buf.toString("latin1", i, j)));
    if (nums.length > 4) return null;
    i = j;
  }
  return nums.length === 4 && nums.every(Number.isSafeInteger) ? nums : null;
}

/** Text of the signature object around a /ByteRange at `at`, with the /Contents gap [b, c) cut out. */
function sigDictText(buf: Buffer, at: number, b: number, c: number): string {
  const lo = Math.min(at, b), hi = Math.max(at, c);
  const winLo = Math.max(0, lo - MAX_SIG_DICT_BYTES);
  const objAt = buf.subarray(winLo, lo).lastIndexOf("obj");
  const endAt = buf.subarray(hi, Math.min(buf.length, hi + MAX_SIG_DICT_BYTES)).indexOf("endobj");
  if (objAt === -1 || endAt === -1) fail("signature dictionary not found around /ByteRange");
  const head = buf.toString("latin1", winLo + objAt + 3, b);
  const tail = buf.toString("latin1", c, hi + endAt);
  if (head.length + tail.length > MAX_SIG_DICT_BYTES || head.includes("endobj") || /\d+\s+\d+\s+obj\b/.test(tail)) {
    fail("/Contents is not inside the signature dictionary");
  }
  return head + tail;
}

interface Located { ranges: [Buffer, Buffer]; cms: Buffer; subFilter: string; appended: number }

function locate(buf: Buffer, at: number, br: number[] | null): Located {
  if (!br) fail("/ByteRange is not four integers");
  const [a, b, c, d] = br!;
  if (a !== 0) fail(`ByteRange starts at ${a}, not 0`);
  if (!(b > 0 && c > b + 1 && c <= buf.length)) fail("ByteRange is not two ordered ranges inside the file");
  if (c + d > buf.length) fail("ByteRange extends past end of file");
  if (buf[b] !== 0x3c || buf[c - 1] !== 0x3e) fail("ByteRange gap is not exactly the /Contents hex string");
  if (c - b - 2 > 2 * MAX_CMS_BYTES) fail(`/Contents larger than ${MAX_CMS_BYTES} bytes`);
  if ((c - b - 2) % 2 !== 0) fail("/Contents has an odd number of hex digits");
  for (let i = b + 1; i < c - 1; i++) if (!isHex(buf[i])) fail("/Contents is not a plain hex string");
  let k = b - 1;
  while (k > 0 && isWs(buf[k])) k--;
  if (buf.toString("latin1", k - 8, k + 1) !== "/Contents") fail("ByteRange gap is not the /Contents value");
  const dict = sigDictText(buf, at, b, c);
  const type = /\/Type\s*\/([A-Za-z0-9.#_-]+)/.exec(dict)?.[1];
  if (type !== undefined && type !== "Sig") fail(`signature dictionary /Type /${type} is not /Sig`);
  const subFilter = /\/SubFilter\s*\/([A-Za-z0-9.#_-]+)/.exec(dict)?.[1];
  if (!subFilter || !SUB_FILTERS.has(subFilter)) fail(`unsupported /SubFilter ${subFilter ?? "(none)"}`);
  return {
    ranges: [buf.subarray(0, b), buf.subarray(c, c + d)],
    cms: Buffer.from(buf.toString("latin1", b + 1, c - 1), "hex"),
    subFilter: subFilter!,
    appended: buf.length - (c + d),
  };
}

// ---- CMS + X.509 ------------------------------------------------------------------------------

function commonName(name: pkijs.RelativeDistinguishedNames): string {
  const v = name.typesAndValues.find((t) => t.type === OID.cn)?.value as { valueBlock?: { value?: unknown } } | undefined;
  return typeof v?.valueBlock?.value === "string" ? v.valueBlock.value : "(no CN)";
}

const ext = (c: pkijs.Certificate, id: string) => c.extensions?.find((e) => e.extnID === id);
function keyUsage(c: pkijs.Certificate): number | null {
  const e = ext(c, OID.keyUsage);
  if (!e) return null;
  const bits = (e.parsedValue as asn1js.BitString | undefined)?.valueBlock?.valueHexView;
  return bits && bits.length ? bits[0] : 0;
}
const isCa = (c: pkijs.Certificate) =>
  (ext(c, OID.basicConstraints)?.parsedValue as pkijs.BasicConstraints | undefined)?.cA === true;

const validAt = (c: Cert, t: Date) => c.cert.notBefore.value <= t && t <= c.cert.notAfter.value;
const issuedBy = (child: Cert, issuer: Cert) => {
  try { return child.cert.issuer.isEqual(issuer.cert.subject) && child.x509.verify(issuer.x509.publicKey); }
  catch { return false; }
};
const sameBytes = (a: ArrayBufferView, b: ArrayBufferView) =>
  Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));

function findSigner(sid: pkijs.SignerInfo["sid"], certs: Cert[]): Cert | undefined {
  if (sid instanceof pkijs.IssuerAndSerialNumber) {
    return certs.find((c) => c.cert.issuer.isEqual(sid.issuer) && c.cert.serialNumber.isEqual(sid.serialNumber));
  }
  // SubjectKeyIdentifier: [0] IMPLICIT OCTET STRING
  const ski = sid instanceof asn1js.Primitive ? sid.valueBlock.valueHexView : undefined;
  if (!ski) return undefined;
  return certs.find((c) => {
    const v = (ext(c.cert, OID.subjectKeyId)?.parsedValue as asn1js.OctetString | undefined)?.valueBlock.valueHexView;
    return v !== undefined && sameBytes(v, ski);
  });
}

function checkKey(key: KeyObject, family: "rsa" | "ec") {
  const t = key.asymmetricKeyType, d = key.asymmetricKeyDetails ?? {};
  if (family === "rsa") {
    if (t !== "rsa" && t !== "rsa-pss") fail(`signature algorithm is RSA but signer key is ${t}`);
    if ((d.modulusLength ?? 0) < 2048) fail(`RSA key of ${d.modulusLength} bits is below 2048`);
  } else {
    if (t !== "ec") fail(`signature algorithm is ECDSA but signer key is ${t}`);
    if (!EC_CURVES.has(d.namedCurve ?? "")) fail(`unsupported EC curve ${d.namedCurve}`);
  }
}

function verifySignerSignature(si: pkijs.SignerInfo, signer: Cert, digestName: string, data: Buffer) {
  const key = createPublicKey({ key: Buffer.from(signer.cert.subjectPublicKeyInfo.toSchema().toBER()), format: "der", type: "spki" });
  const alg = si.signatureAlgorithm.algorithmId;
  const sig = Buffer.from(si.signature.valueBlock.valueHexView);
  let ok: boolean;
  if (alg === OID.rsaEncryption || RSA_PKCS1[alg]) {
    checkKey(key, "rsa");
    ok = cryptoVerify(RSA_PKCS1[alg] ?? digestName, data, { key, padding: constants.RSA_PKCS1_PADDING }, sig);
  } else if (alg === OID.rsaPss) {
    checkKey(key, "rsa");
    if (!si.signatureAlgorithm.algorithmParams) fail("RSASSA-PSS without parameters (SHA-1) is not accepted");
    const p = new pkijs.RSASSAPSSParams({ schema: si.signatureAlgorithm.algorithmParams });
    const hash = DIGESTS[p.hashAlgorithm.algorithmId];
    if (!hash) fail("RSASSA-PSS hash must be SHA-256/384/512");
    const mgfHash = p.maskGenAlgorithm.algorithmParams
      ? new pkijs.AlgorithmIdentifier({ schema: p.maskGenAlgorithm.algorithmParams }).algorithmId : "";
    if (p.maskGenAlgorithm.algorithmId !== OID.mgf1 || DIGESTS[mgfHash] !== hash) fail("RSASSA-PSS MGF1 hash must match");
    ok = cryptoVerify(hash, data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: p.saltLength }, sig);
  } else if (ECDSA[alg] || alg === OID.ecPublicKey) {
    checkKey(key, "ec");
    ok = cryptoVerify(ECDSA[alg] ?? digestName, data, { key, dsaEncoding: "der" }, sig);
  } else {
    return fail(`unsupported signature algorithm ${alg}`);
  }
  if (!ok) fail("signature does not verify with the signer certificate");
}

function verifyChain(signer: Cert, certs: Cert[], trust: TrustList, t: Date, dateStr: string) {
  const path: Cert[] = [signer];
  let cur = signer;
  for (;;) {
    const root = trust.roots.find((r) => r.der.equals(cur.der) || issuedBy(cur, r));
    if (root) {
      if (!root.der.equals(cur.der)) path.push(root);
      break;
    }
    if (path.length > MAX_CHAIN) fail("certificate chain too long");
    const next = certs.find((c) => !path.includes(c) && issuedBy(cur, c));
    if (!next) fail(`untrusted: chain from "${signer.cn}" does not reach a trusted root`);
    if (!isCa(next!.cert)) fail(`issuer "${next!.cn}" is not a CA`);
    const ku = keyUsage(next!.cert);
    if (ku !== null && !(ku & KU_KEY_CERT_SIGN)) fail(`issuer "${next!.cn}" lacks keyCertSign`);
    path.push(next!);
    cur = next!;
  }
  for (const c of path) if (!validAt(c, t)) fail(`certificate "${c.cn}" not valid at as_of ${dateStr}`);
}

function verifyCms(loc: Located, trust: TrustList, asOf: number): string {
  const a = asn1js.fromBER(loc.cms);
  if (a.offset === -1) fail("CMS is not valid BER/DER");
  for (let i = a.offset; i < loc.cms.length; i++) if (loc.cms[i] !== 0) fail("trailing data after CMS");
  const ci = new pkijs.ContentInfo({ schema: a.result });
  if (ci.contentType !== OID.signedData) fail(`CMS content type ${ci.contentType} is not SignedData`);
  const sd = new pkijs.SignedData({ schema: ci.content });
  if (sd.encapContentInfo.eContent) fail("CMS is not detached");
  if (sd.signerInfos.length !== 1) fail(`CMS has ${sd.signerInfos.length} signers, expected 1`);
  const raw = (sd.certificates ?? []).filter((c): c is pkijs.Certificate => c instanceof pkijs.Certificate);
  if (raw.length > MAX_CERTS) fail(`CMS embeds more than ${MAX_CERTS} certificates`);
  const certs = raw.map((c) => parseCert(new Uint8Array(c.toSchema().toBER())));
  const si = sd.signerInfos[0];
  const signer = findSigner(si.sid, certs);
  if (!signer) fail("signer certificate is not embedded in the CMS");
  const cn = signer!.cn;
  try {
    const digestName = DIGESTS[si.digestAlgorithm.algorithmId];
    if (!digestName) fail(`unsupported digest algorithm ${si.digestAlgorithm.algorithmId}`);
    const attrs = si.signedAttrs?.attributes;
    if (!attrs || !si.signedAttrs!.encodedValue.byteLength) fail("CMS has no signed attributes");
    const one = (type: string) => {
      const found = attrs!.filter((x) => x.type === type);
      if (found.length !== 1 || found[0].values.length !== 1) fail(`signed attribute ${type} must appear exactly once`);
      return found[0].values[0];
    };
    const ct = one(OID.contentType);
    if (!(ct instanceof asn1js.ObjectIdentifier) || ct.valueBlock.toString() !== OID.data) fail("contentType attribute is not id-data");
    const md = one(OID.messageDigest);
    if (!(md instanceof asn1js.OctetString)) fail("messageDigest attribute is not an OCTET STRING");
    const h = createHash(digestName!);
    for (const r of loc.ranges) h.update(r);
    if (!sameBytes((md as asn1js.OctetString).valueBlock.valueHexView, h.digest())) {
      fail(`messageDigest does not match the ${digestName} of the signed byte ranges`);
    }
    verifySignerSignature(si, signer!, digestName!, Buffer.from(si.signedAttrs!.encodedValue));
    const ku = keyUsage(signer!.cert);
    if (ku !== null && !(ku & (KU_DIGITAL_SIGNATURE | KU_NON_REPUDIATION))) {
      fail("signer certificate lacks digitalSignature/nonRepudiation keyUsage");
    }
    const t = new Date(asOf * 1000);
    verifyChain(signer!, certs, trust, t, t.toISOString().slice(0, 10));
  } catch (e) {
    if (e instanceof Invalid) e.cn ??= cn;
    throw e;
  }
  return cn;
}

/** Every signature in the PDF, in file order. [] = unsigned. Never throws. */
export function verifyPdfSignatures(bytes: Uint8Array, trust: TrustList, asOf: number): SignatureResult[] {
  const out: SignatureResult[] = [];
  try {
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (buf.length > MAX_PDF_BYTES) {
      return buf.indexOf("/ByteRange") === -1 ? [] : [{ valid: false, reason: `PDF larger than ${MAX_PDF_BYTES} bytes`, signer_cn: null, sub_filter: null }];
    }
    const NEEDLE = "/ByteRange";
    for (let at = buf.indexOf(NEEDLE); at !== -1; at = buf.indexOf(NEEDLE, at + NEEDLE.length)) {
      if (out.length === MAX_SIGNATURES) {
        out.push({ valid: false, reason: `more than ${MAX_SIGNATURES} signatures`, signer_cn: null, sub_filter: null });
        break;
      }
      let subFilter: string | null = null;
      try {
        const loc = locate(buf, at, parseByteRange(buf, at + NEEDLE.length));
        subFilter = loc.subFilter;
        if (loc.appended > 0) {
          // Report the signer anyway, but bytes after the signed ranges always invalidate.
          let cn: string | null = null;
          try { cn = verifyCms(loc, trust, asOf); } catch (e) { cn = e instanceof Invalid ? e.cn : null; }
          const err = new Invalid(`modified after signing: ${loc.appended} bytes after the signed ranges`);
          err.cn = cn;
          throw err;
        }
        const cn = verifyCms(loc, trust, asOf);
        out.push({ valid: true, reason: "ok", signer_cn: cn, sub_filter: subFilter });
      } catch (e) {
        const [reason, cn] = e instanceof Invalid ? [e.message, e.cn] : [`malformed: ${(e as Error)?.message ?? String(e)}`, null];
        out.push({ valid: false, reason, signer_cn: cn, sub_filter: subFilter });
      }
    }
  } catch (e) {
    out.push({ valid: false, reason: `malformed: ${(e as Error)?.message ?? String(e)}`, signer_cn: null, sub_filter: null });
  }
  return out;
}

