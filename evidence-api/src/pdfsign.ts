// Test/fixture signer for C08: builds X.509 certificates and PAdES-style detached CMS signatures.
// The pipeline never imports this; make-packs and the tests do. With RSA PKCS#1 v1.5 and a fixed
// signingTime the output bytes are a pure function of (PDF, key, certificate), so signed packs
// regenerate byte-identically in CI.
import { constants, createHash, createPublicKey, sign as cryptoSign, type KeyObject } from "node:crypto";
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import { PDFArray, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString } from "pdf-lib";

const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const SHA_OID = { sha256: "2.16.840.1.101.3.4.2.1", sha384: "2.16.840.1.101.3.4.2.2", sha512: "2.16.840.1.101.3.4.2.3" };
export type Hash = keyof typeof SHA_OID;
export type Scheme = "pkcs1" | "pss" | "ecdsa";

const alg = (algorithmId: string, params?: asn1js.AsnType) =>
  new pkijs.AlgorithmIdentifier(params ? { algorithmId, algorithmParams: params } : { algorithmId });

function sigAlg(scheme: Scheme, hash: Hash): pkijs.AlgorithmIdentifier {
  if (scheme === "ecdsa") return alg({ sha256: "1.2.840.10045.4.3.2", sha384: "1.2.840.10045.4.3.3", sha512: "1.2.840.10045.4.3.4" }[hash]);
  if (scheme === "pss") {
    const h = alg(SHA_OID[hash], new asn1js.Null());
    const params = new pkijs.RSASSAPSSParams({
      hashAlgorithm: h,
      maskGenAlgorithm: alg("1.2.840.113549.1.1.8", h.toSchema()),
      saltLength: { sha256: 32, sha384: 48, sha512: 64 }[hash],
    });
    return alg("1.2.840.113549.1.1.10", params.toSchema());
  }
  return alg({ sha256: "1.2.840.113549.1.1.11", sha384: "1.2.840.113549.1.1.12", sha512: "1.2.840.113549.1.1.13" }[hash], new asn1js.Null());
}

function rawSign(scheme: Scheme, hash: Hash, data: Uint8Array, key: KeyObject): Buffer {
  if (scheme === "pss") return cryptoSign(hash, data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: { sha256: 32, sha384: 48, sha512: 64 }[hash] });
  if (scheme === "ecdsa") return cryptoSign(hash, data, { key, dsaEncoding: "der" });
  return cryptoSign(hash, data, { key, padding: constants.RSA_PKCS1_PADDING });
}

const schemeFor = (key: KeyObject): Scheme => (key.asymmetricKeyType === "ec" ? "ecdsa" : "pkcs1");

function name(cn: string, o: string): pkijs.RelativeDistinguishedNames {
  return new pkijs.RelativeDistinguishedNames({
    typesAndValues: [
      new pkijs.AttributeTypeAndValue({ type: "2.5.4.6", value: new asn1js.PrintableString({ value: "IN" }) }),
      new pkijs.AttributeTypeAndValue({ type: "2.5.4.10", value: new asn1js.Utf8String({ value: o }) }),
      new pkijs.AttributeTypeAndValue({ type: "2.5.4.3", value: new asn1js.Utf8String({ value: cn }) }),
    ],
  });
}

export interface CertSpec {
  cn: string;
  org?: string;
  serial: number;
  notBefore: Date;
  notAfter: Date;
  publicKey: KeyObject;
  ca: boolean;
  /** keyUsage bits (first byte); default CA = keyCertSign|cRLSign, leaf = digitalSignature|nonRepudiation. null = omit. */
  keyUsage?: number | null;
  /** Issuer certificate + key; omit for self-signed (uses `signingKey`). */
  issuer?: { der: Uint8Array; key: KeyObject };
  signingKey?: KeyObject;
}

/** Build a DER X.509 v3 certificate. Deterministic for RSA PKCS#1 v1.5 issuers. */
export function makeCert(s: CertSpec): Buffer {
  const c = new pkijs.Certificate();
  const org = s.org ?? "INQUEST TEST ONLY (synthetic)";
  c.version = 2;
  c.serialNumber = new asn1js.Integer({ value: s.serial });
  const subject = name(s.cn, org);
  c.subject = subject;
  let issuerKey: KeyObject;
  if (s.issuer) {
    const ic = new pkijs.Certificate({ schema: asn1js.fromBER(s.issuer.der).result });
    c.issuer = ic.subject;
    issuerKey = s.issuer.key;
  } else {
    c.issuer = subject;
    issuerKey = s.signingKey!;
  }
  c.notBefore.value = s.notBefore;
  c.notAfter.value = s.notAfter;
  const spki = s.publicKey.export({ type: "spki", format: "der" });
  c.subjectPublicKeyInfo.fromSchema(asn1js.fromBER(spki).result);
  const ku = s.keyUsage === undefined ? (s.ca ? 0x06 : 0xc0) : s.keyUsage;
  c.extensions = [
    new pkijs.Extension({ extnID: "2.5.29.19", critical: true, extnValue: new pkijs.BasicConstraints({ cA: s.ca }).toSchema().toBER(false) }),
    new pkijs.Extension({
      extnID: "2.5.29.14",
      extnValue: new asn1js.OctetString({ valueHex: ab(createHash("sha1").update(spki).digest()) }).toBER(false),
    }),
  ];
  if (ku !== null) {
    c.extensions.push(new pkijs.Extension({
      extnID: "2.5.29.15", critical: true,
      extnValue: new asn1js.BitString({ valueHex: ab(new Uint8Array([ku])), unusedBits: 0 }).toBER(false),
    }));
  }
  const scheme = schemeFor(issuerKey);
  const hash: Hash = issuerKey.asymmetricKeyDetails?.namedCurve === "secp384r1" ? "sha384" : "sha256";
  c.signature = sigAlg(scheme, hash);
  c.signatureAlgorithm = sigAlg(scheme, hash);
  const tbs = new Uint8Array(c.encodeTBS().toBER(false));
  c.tbsView = tbs;
  c.signatureValue = new asn1js.BitString({ valueHex: ab(rawSign(scheme, hash, tbs, issuerKey)) });
  return Buffer.from(c.toSchema(false).toBER(false));
}

export const toPem = (der: Uint8Array, label = "CERTIFICATE") =>
  `-----BEGIN ${label}-----\n${Buffer.from(der).toString("base64").replace(/.{1,64}/g, "$&\n")}-----END ${label}-----\n`;

export interface Signer {
  key: KeyObject;
  /** Signer certificate first, then any intermediates to embed. */
  certs: Uint8Array[];
}

export interface CmsOpts {
  hash?: Hash;
  scheme?: Scheme;
  signingTime?: Date;
}

/** Detached CMS SignedData over the concatenated byte ranges. */
export function buildCms(ranges: Uint8Array[], signer: Signer, o: CmsOpts = {}): Buffer {
  const hash = o.hash ?? "sha256";
  const scheme = o.scheme ?? schemeFor(signer.key);
  const h = createHash(hash);
  for (const r of ranges) h.update(r);
  const certs = signer.certs.map((d) => new pkijs.Certificate({ schema: asn1js.fromBER(d).result }));
  const attrs = [
    new pkijs.Attribute({ type: "1.2.840.113549.1.9.3", values: [new asn1js.ObjectIdentifier({ value: "1.2.840.113549.1.7.1" })] }),
    new pkijs.Attribute({ type: "1.2.840.113549.1.9.5", values: [new asn1js.UTCTime({ valueDate: o.signingTime ?? new Date(Date.UTC(2026, 10, 1)) })] }),
    new pkijs.Attribute({ type: "1.2.840.113549.1.9.4", values: [new asn1js.OctetString({ valueHex: ab(h.digest()) })] }),
  ];
  // DER SET OF: sort by encoding.
  const enc = attrs.map((a) => Buffer.from(a.toSchema().toBER(false)));
  const sorted = attrs.map((a, i) => [a, enc[i]] as const).sort((x, y) => Buffer.compare(x[1], y[1])).map(([a]) => a);
  const toSign = Buffer.from(new asn1js.Set({ value: sorted.map((a) => a.toSchema()) }).toBER(false));
  const signerInfo = new pkijs.SignerInfo({
    version: 1,
    sid: new pkijs.IssuerAndSerialNumber({ issuer: certs[0].issuer, serialNumber: certs[0].serialNumber }),
    digestAlgorithm: alg(SHA_OID[hash], new asn1js.Null()),
    signedAttrs: new pkijs.SignedAndUnsignedAttributes({ type: 0, attributes: sorted }),
    signatureAlgorithm: scheme === "pkcs1" ? alg("1.2.840.113549.1.1.1", new asn1js.Null()) : sigAlg(scheme, hash),
    signature: new asn1js.OctetString({ valueHex: ab(rawSign(scheme, hash, toSign, signer.key)) }),
  });
  const sd = new pkijs.SignedData({
    version: 1,
    digestAlgorithms: [alg(SHA_OID[hash], new asn1js.Null())],
    encapContentInfo: new pkijs.EncapsulatedContentInfo({ eContentType: "1.2.840.113549.1.7.1" }),
    certificates: certs,
    signerInfos: [signerInfo],
  });
  const ci = new pkijs.ContentInfo({ contentType: "1.2.840.113549.1.7.2", content: sd.toSchema(true) });
  return Buffer.from(ci.toSchema().toBER(false));
}

export const CONTENTS_BYTES = 8192;
const BR_PLACEHOLDER = "**********";

/** Add an empty signature field + /Sig dictionary with placeholder /ByteRange and /Contents. */
export async function addPlaceholder(pdf: Uint8Array, subFilter = "ETSI.CAdES.detached"): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const ctx = doc.context;
  const byteRange = PDFArray.withContext(ctx);
  byteRange.push(PDFNumber.of(0));
  for (let i = 0; i < 3; i++) byteRange.push(PDFName.of(BR_PLACEHOLDER));
  const sig = ctx.register(ctx.obj({
    Type: "Sig",
    Filter: "Adobe.PPKLite",
    SubFilter: subFilter,
    ByteRange: byteRange,
    Contents: PDFHexString.of("0".repeat(CONTENTS_BYTES * 2)),
    Reason: PDFString.of("Issued document (INQUEST TEST ONLY)"),
  }));
  const page = doc.getPages()[0];
  const widget = ctx.register(ctx.obj({
    Type: "Annot", Subtype: "Widget", FT: "Sig", Rect: [0, 0, 0, 0], F: 4,
    T: PDFString.of("Signature1"), V: sig, P: page.ref,
  }));
  page.node.set(PDFName.of("Annots"), ctx.obj([widget]));
  doc.catalog.set(PDFName.of("AcroForm"), ctx.obj({ SigFlags: 3, Fields: [widget] }));
  return doc.save({ useObjectStreams: false });
}

export interface Prepared { bytes: Buffer; ranges: [Buffer, Buffer]; contentsAt: number; contentsLen: number }

/** Fill in /ByteRange for a PDF produced by addPlaceholder. */
export function prepare(withPlaceholder: Uint8Array): Prepared {
  const buf = Buffer.from(withPlaceholder);
  const ph = `[ 0 /${BR_PLACEHOLDER} /${BR_PLACEHOLDER} /${BR_PLACEHOLDER} ]`;
  const brAt = buf.indexOf(ph);
  const cAt = buf.indexOf(`<${"0".repeat(CONTENTS_BYTES * 2)}>`);
  if (brAt === -1 || cAt === -1) throw new Error("signature placeholder not found");
  const b = cAt, c = cAt + CONTENTS_BYTES * 2 + 2, d = buf.length - c;
  const br = `[0 ${b} ${c} ${d}]`;
  if (br.length > ph.length) throw new Error("ByteRange does not fit placeholder");
  buf.write(br.padEnd(ph.length, " "), brAt, "latin1");
  return { bytes: buf, ranges: [buf.subarray(0, b), buf.subarray(c)], contentsAt: b + 1, contentsLen: CONTENTS_BYTES * 2 };
}

/** Write a CMS blob into the prepared /Contents placeholder. */
export function embed(p: Prepared, cms: Uint8Array): Buffer {
  const hexStr = Buffer.from(cms).toString("hex");
  if (hexStr.length > p.contentsLen) throw new Error(`CMS of ${cms.length} bytes exceeds the placeholder`);
  const out = Buffer.from(p.bytes);
  out.write(hexStr.padEnd(p.contentsLen, "0"), p.contentsAt, "latin1");
  return out;
}

/** Sign a PDF: placeholder, ByteRange, detached CMS. Returns the signed bytes and the CMS. */
export async function signPdf(pdf: Uint8Array, signer: Signer, o: CmsOpts & { subFilter?: string } = {}): Promise<{ bytes: Buffer; cms: Buffer }> {
  const p = prepare(await addPlaceholder(pdf, o.subFilter));
  const cms = buildCms(p.ranges, signer, o);
  return { bytes: embed(p, cms), cms };
}

export const publicKeyOf = (key: KeyObject) => createPublicKey(key);
