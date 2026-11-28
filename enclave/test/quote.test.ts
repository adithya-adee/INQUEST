import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { address, getAddressEncoder } from "@solana/kit";
import { toHex } from "@inquest/publisher";
import {
  OFFSETS,
  QuoteError,
  SIGNED_LEN,
  SIG_DATA_OFFSET,
  bindingReportData,
  docHash,
  gateMeasurement,
  parseTdxQuote,
  quoteSignatureValid,
} from "../src/index.js";
import { SIM, SIM_QUOTE } from "./helpers.js";

/** End of signature data in the fixture (before dstack's zero padding). */
const SIM_END = SIG_DATA_OFFSET + Buffer.from(SIM_QUOTE).readUInt32LE(SIGNED_LEN);

function setU32(b: Uint8Array, o: number, v: number) {
  new DataView(b.buffer, b.byteOffset, b.byteLength).setUint32(o, v, true);
}
function setU16(b: Uint8Array, o: number, v: number) {
  new DataView(b.buffer, b.byteOffset, b.byteLength).setUint16(o, v, true);
}

describe("TDX v4 quote parser (simulator fixture)", () => {
  const q = parseTdxQuote(SIM_QUOTE);

  it("reads header fields", () => {
    expect(q.version).toBe(4);
    expect(q.attestationKeyType).toBe(2);
    expect(q.teeType).toBe(0x81);
    expect(q.certDataType).toBe(6);
  });

  it("extracts report_data that binds the fixture's pubkey and code_hash", () => {
    const pub = new Uint8Array(getAddressEncoder().encode(address(SIM.pubkey)));
    expect(toHex(q.reportData)).toBe(toHex(bindingReportData(pub, SIM.code_hash)));
    expect(toHex(q.reportData)).toBe(SIM.report_data_hex);
  });

  it("extracts 48-byte MRTD and RTMR0..3 at the documented offsets", () => {
    expect(q.mrTd).toHaveLength(48);
    expect(q.rtmr.map((r) => r.length)).toEqual([48, 48, 48, 48]);
    expect(toHex(q.mrTd)).toBe(toHex(SIM_QUOTE.subarray(OFFSETS.mrTd, OFFSETS.mrTd + 48)));
    expect(toHex(q.rtmr[3])).toBe(toHex(SIM_QUOTE.subarray(520, 568)));
    expect(toHex(gateMeasurement(q))).toBe(SIM.measurement_hex);
    expect(q.mrTd.some((b) => b !== 0)).toBe(true);
  });

  it("doc_hash is SHA-256 of the raw quote", () => {
    expect(toHex(docHash(SIM_QUOTE))).toBe(createHash("sha256").update(SIM_QUOTE).digest("hex"));
    expect(toHex(docHash(SIM_QUOTE))).toBe(SIM.doc_hash_hex);
  });

  it("tolerates dstack's zero padding after the signature data, and only zeros", () => {
    expect(q.padding).toBe(SIM_QUOTE.length - SIM_END);
    expect(q.signatureData).toHaveLength(SIM_END - SIG_DATA_OFFSET);
    expect(parseTdxQuote(SIM_QUOTE.slice(0, SIM_END)).padding).toBe(0);
    expect(parseTdxQuote(Uint8Array.from([...SIM_QUOTE, 0, 0])).padding).toBe(q.padding + 2);
  });

  it("the simulator quote's signature does not verify (report_data was patched)", () => {
    expect(quoteSignatureValid(q)).toBe(false);
  });
});

describe("TDX v4 quote parser rejects malformed input", () => {
  const cases: [string, () => Uint8Array, RegExp][] = [
    ["empty", () => new Uint8Array(), /too short/],
    ["header + body only", () => SIM_QUOTE.slice(0, SIGNED_LEN), /too short/],
    ["truncated inside signature data", () => SIM_QUOTE.slice(0, SIM_END - 1), /truncated/],
    ["non-zero trailing byte", () => Uint8Array.from([...SIM_QUOTE, 1]), /non-zero trailing/],
    [
      "version 5",
      () => {
        const b = SIM_QUOTE.slice();
        setU16(b, 0, 5);
        return b;
      },
      /version 5/,
    ],
    [
      "attestation key type 3",
      () => {
        const b = SIM_QUOTE.slice();
        setU16(b, 2, 3);
        return b;
      },
      /key type 3/,
    ],
    [
      "SGX tee_type",
      () => {
        const b = SIM_QUOTE.slice();
        setU32(b, 4, 0);
        return b;
      },
      /not a TDX quote/,
    ],
    [
      "signature_data_len too large",
      () => {
        const b = SIM_QUOTE.slice();
        setU32(b, SIGNED_LEN, b.length);
        return b;
      },
      /truncated/,
    ],
    [
      "signature_data_len too small",
      () => {
        const b = SIM_QUOTE.slice();
        setU32(b, SIGNED_LEN, 10);
        return b;
      },
      /signature data too short/,
    ],
    [
      "certification data length wrong",
      () => {
        const b = SIM_QUOTE.slice();
        setU32(b, SIG_DATA_OFFSET + 130, 1);
        return b;
      },
      /certification data length/,
    ],
  ];
  it.each(cases)("%s", (_name, make, re) => {
    expect(() => parseTdxQuote(make())).toThrow(QuoteError);
    expect(() => parseTdxQuote(make())).toThrow(re);
  });
});

describe("quote signature check", () => {
  it("passes for a quote signed by its embedded attestation key, fails once a byte changes", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    const b = SIM_QUOTE.slice();
    const sig = sign("sha256", b.subarray(0, SIGNED_LEN), { key: privateKey, dsaEncoding: "ieee-p1363" });
    b.set(sig, SIG_DATA_OFFSET);
    b.set(Buffer.from(jwk.x!, "base64url"), SIG_DATA_OFFSET + 64);
    b.set(Buffer.from(jwk.y!, "base64url"), SIG_DATA_OFFSET + 96);
    expect(quoteSignatureValid(parseTdxQuote(b))).toBe(true);

    b[OFFSETS.reportData] = (b[OFFSETS.reportData] ?? 0) ^ 1;
    expect(quoteSignatureValid(parseTdxQuote(b))).toBe(false);
  });
});
