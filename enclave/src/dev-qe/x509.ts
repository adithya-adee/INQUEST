// Minimal DER / X.509 v3 builder for the local dev PKI (ECDSA P-256 + SHA-256).
// Node's crypto verifies X.509 but cannot issue it, so certificates are
// assembled here from RFC 5280 structures and signed with node:crypto.
import { createPublicKey, randomBytes, sign, type KeyObject } from "node:crypto";

function len(n: number): Uint8Array {
  if (n < 0x80) return Uint8Array.of(n);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

export function tlv(tag: number, content: Uint8Array): Uint8Array {
  return Buffer.concat([Uint8Array.of(tag), len(content.length), content]);
}

const seq = (...parts: Uint8Array[]) => tlv(0x30, Buffer.concat(parts));
const set = (...parts: Uint8Array[]) => tlv(0x31, Buffer.concat(parts));
const explicit = (n: number, content: Uint8Array) => tlv(0xa0 | n, content);
const octets = (b: Uint8Array) => tlv(0x04, b);
const bool = (v: boolean) => tlv(0x01, Uint8Array.of(v ? 0xff : 0));
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, "utf8"));

function bits(b: Uint8Array, unused = 0): Uint8Array {
  return tlv(0x03, Buffer.concat([Uint8Array.of(unused), b]));
}

/** DER INTEGER from unsigned big-endian bytes. */
function uint(b: Uint8Array): Uint8Array {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  const v = b.subarray(i);
  return tlv(0x02, (v[0] ?? 0) & 0x80 ? Buffer.concat([Uint8Array.of(0), v]) : v);
}

function oid(dotted: string): Uint8Array {
  const [a, b, ...rest] = dotted.split(".").map(Number) as [number, number, ...number[]];
  const out = [a * 40 + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) chunk.unshift(0x80 | (v & 0x7f));
    out.push(...chunk);
  }
  return tlv(0x06, Uint8Array.from(out));
}

function time(d: Date): Uint8Array {
  const iso = d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z"; // YYYYMMDDHHMMSSZ
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(iso.slice(2))) : tlv(0x18, Buffer.from(iso));
}

const OID = {
  ecdsaWithSHA256: "1.2.840.10045.4.3.2",
  commonName: "2.5.4.3",
  organizationName: "2.5.4.10",
  basicConstraints: "2.5.29.19",
  keyUsage: "2.5.29.15",
};

export interface CertName {
  cn: string;
  o: string;
}

function name(n: CertName): Uint8Array {
  return seq(set(seq(oid(OID.organizationName), utf8(n.o))), set(seq(oid(OID.commonName), utf8(n.cn))));
}

function ext(id: string, critical: boolean, value: Uint8Array): Uint8Array {
  return seq(oid(id), bool(critical), octets(value));
}

export interface IssueOptions {
  subject: CertName;
  subjectKey: KeyObject; // public (or private; its public half is used)
  issuer: CertName;
  issuerKey: KeyObject; // private
  ca: boolean;
  notBefore: Date;
  notAfter: Date;
  serial?: Uint8Array;
  /** basicConstraints pathLenConstraint for a CA (default 1); null omits it. */
  pathLen?: number | null;
  /** keyUsage: "auto" = keyCertSign|cRLSign for a CA, digitalSignature for a leaf; "omit" leaves it out. */
  keyUsage?: "auto" | "omit" | "ca" | "leaf";
}

/** Issue an X.509 v3 certificate; returns DER. */
export function issueCert(o: IssueOptions): Uint8Array {
  const spki = createPublicKey(o.subjectKey).export({ type: "spki", format: "der" });
  const alg = seq(oid(OID.ecdsaWithSHA256));
  const serial = o.serial ?? (() => {
    const s = randomBytes(16);
    s[0] = (s[0]! & 0x7f) | 0x01;
    return s;
  })();
  const pathLen = o.pathLen === undefined ? 1 : o.pathLen;
  const basic = o.ca ? seq(bool(true), ...(pathLen === null ? [] : [uint(Uint8Array.of(pathLen))])) : seq();
  // keyUsage: CA = keyCertSign(5) | cRLSign(6) -> 0x06 (1 unused bit); leaf = digitalSignature(0) -> 0x80 (7 unused).
  const ku = o.keyUsage === undefined || o.keyUsage === "auto" ? (o.ca ? "ca" : "leaf") : o.keyUsage;
  const usage = ku === "ca" ? bits(Uint8Array.of(0x06), 1) : bits(Uint8Array.of(0x80), 7);
  const exts = [ext(OID.basicConstraints, true, basic), ...(ku === "omit" ? [] : [ext(OID.keyUsage, true, usage)])];
  const tbs = seq(
    explicit(0, uint(Uint8Array.of(2))),
    uint(serial),
    alg,
    name(o.issuer),
    seq(time(o.notBefore), time(o.notAfter)),
    name(o.subject),
    spki,
    explicit(3, seq(...exts)),
  );
  const sig = sign("sha256", tbs, o.issuerKey); // DER ECDSA-Sig-Value
  return seq(tbs, alg, bits(sig));
}

export function toPem(der: Uint8Array): string {
  const b64 = Buffer.from(der).toString("base64").replace(/.{1,64}/g, "$&\n");
  return `-----BEGIN CERTIFICATE-----\n${b64}-----END CERTIFICATE-----\n`;
}
