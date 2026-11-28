// Minimal DER reader: just enough to pull basicConstraints and keyUsage out of
// an X.509 certificate (node:crypto's X509Certificate exposes neither pathLen
// nor the key usage bits).
import type { X509Certificate } from "node:crypto";

interface Tlv {
  tag: number;
  /** content bytes */
  v: Uint8Array;
  /** total length including header */
  size: number;
}

function readTlv(b: Uint8Array, o: number): Tlv {
  const tag = b[o];
  let n = b[o + 1];
  if (tag === undefined || n === undefined) throw new Error("DER: truncated");
  let h = 2;
  if (n & 0x80) {
    const k = n & 0x7f;
    if (k === 0 || k > 4) throw new Error("DER: bad length");
    n = 0;
    for (let i = 0; i < k; i++) n = n * 256 + (b[o + 2 + i] ?? NaN);
    h += k;
  }
  if (!Number.isFinite(n) || o + h + n > b.length) throw new Error("DER: truncated");
  return { tag, v: b.subarray(o + h, o + h + n), size: h + n };
}

function children(b: Uint8Array): Tlv[] {
  const out: Tlv[] = [];
  for (let o = 0; o < b.length; ) {
    const t = readTlv(b, o);
    out.push(t);
    o += t.size;
  }
  return out;
}

function oidString(v: Uint8Array): string {
  const first = v[0] ?? 0;
  const parts = [Math.floor(first / 40), first % 40];
  let acc = 0;
  for (const byte of v.subarray(1)) {
    acc = acc * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) {
      parts.push(acc);
      acc = 0;
    }
  }
  return parts.join(".");
}

export interface CertConstraints {
  /** basicConstraints present */
  hasBasicConstraints: boolean;
  ca: boolean;
  pathLen?: number;
  /** keyUsage bits (bit 0 = digitalSignature … bit 5 = keyCertSign), undefined when absent */
  keyUsage?: Set<number>;
}

export const KU_DIGITAL_SIGNATURE = 0;
export const KU_KEY_CERT_SIGN = 5;

export function certConstraints(cert: X509Certificate): CertConstraints {
  const [certSeq] = children(cert.raw);
  if (!certSeq || certSeq.tag !== 0x30) throw new Error("DER: not a certificate");
  const [tbs] = children(certSeq.v);
  if (!tbs || tbs.tag !== 0x30) throw new Error("DER: no tbsCertificate");
  const out: CertConstraints = { hasBasicConstraints: false, ca: false };
  const extWrap = children(tbs.v).find((t) => t.tag === 0xa3);
  if (!extWrap) return out;
  const [exts] = children(extWrap.v);
  for (const ext of children(exts?.v ?? new Uint8Array())) {
    const parts = children(ext.v);
    const id = parts[0] && parts[0].tag === 0x06 ? oidString(parts[0].v) : "";
    const value = parts[parts.length - 1];
    if (!value || value.tag !== 0x04) continue;
    if (id === "2.5.29.19") {
      out.hasBasicConstraints = true;
      const [bc] = children(value.v);
      for (const f of children(bc?.v ?? new Uint8Array())) {
        if (f.tag === 0x01) out.ca = f.v[0] !== 0;
        if (f.tag === 0x02) out.pathLen = f.v.reduce((a, x) => a * 256 + x, 0);
      }
    } else if (id === "2.5.29.15") {
      const [bits] = children(value.v);
      if (!bits || bits.tag !== 0x03) throw new Error("DER: bad keyUsage");
      const set = new Set<number>();
      bits.v.subarray(1).forEach((byte, i) => {
        for (let j = 0; j < 8; j++) if (byte & (0x80 >> j)) set.add(i * 8 + j);
      });
      out.keyUsage = set;
    }
  }
  return out;
}
