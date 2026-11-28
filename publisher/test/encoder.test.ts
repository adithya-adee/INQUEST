import { describe, expect, it } from "vitest";
import {
  EncodingError,
  U64_MAX,
  concatBytes,
  decodeAttestationAccount,
  decodeAttestationData,
  encodeAttestationData,
  fromHex,
  toHex,
  u32,
} from "../src/index.js";
import { V, fixtureFields } from "./fixture.js";

describe("attestation data encoder", () => {
  it("encode(fields) == fixture data_hex (177 bytes)", () => {
    const bytes = encodeAttestationData(fixtureFields());
    expect(toHex(bytes)).toBe(V.data_hex);
    expect(bytes.length).toBe(177);
  });

  it("decode(fixture) == fields", () => {
    expect(decodeAttestationData(fromHex(V.data_hex))).toEqual(fixtureFields());
  });

  it("round-trips u64 max NAV and negative i64 as_of", () => {
    const f = { ...fixtureFields(), nav_total_minor: U64_MAX, as_of: -1n };
    expect(decodeAttestationData(encodeAttestationData(f))).toEqual(f);
  });

  it("documented offsets hold", () => {
    const b = fromHex(V.data_hex);
    expect(b[0]).toBe(1);
    expect(b[1]).toBe(4);
    const dv = new DataView(b.buffer, b.byteOffset);
    expect(dv.getUint32(2, true)).toBe(127);
    expect(dv.getBigUint64(6, true)).toBe(1_250_000_000n);
    expect(dv.getBigInt64(14, true)).toBe(BigInt(V.fields.as_of));
    expect(dv.getUint32(22, true)).toBe(32);
    expect(dv.getUint32(58, true)).toBe(32);
    expect(dv.getUint32(94, true)).toBe(V.fields.asset_id.length);
  });

  it("rejects trailing bytes", () => {
    const b = concatBytes([fromHex(V.data_hex), Uint8Array.of(0)]);
    expect(() => decodeAttestationData(b)).toThrow(EncodingError);
  });

  it("rejects truncated data", () => {
    const b = fromHex(V.data_hex).slice(0, 176);
    expect(() => decodeAttestationData(b)).toThrow(EncodingError);
  });

  it("decode rejects a 31-byte evidence_root (SAS accepts it, we must not)", () => {
    const full = fromHex(V.data_hex);
    const short = concatBytes([full.slice(0, 22), u32(31), full.slice(26, 57), full.slice(58)]);
    expect(() => decodeAttestationData(short)).toThrow(/evidence_root must be 32 bytes/);
  });

  it("encode rejects non-32-byte hashes", () => {
    expect(() => encodeAttestationData({ ...fixtureFields(), evidence_root: new Uint8Array(31) })).toThrow(EncodingError);
    expect(() => encodeAttestationData({ ...fixtureFields(), inputs_hash: new Uint8Array(33) })).toThrow(EncodingError);
  });

  it("encode rejects out-of-range integers", () => {
    const f = fixtureFields();
    expect(() => encodeAttestationData({ ...f, overall: 0 })).toThrow(EncodingError);
    expect(() => encodeAttestationData({ ...f, tier: 5 })).toThrow(EncodingError);
    expect(() => encodeAttestationData({ ...f, checks_bitmap: 2 ** 32 })).toThrow(EncodingError);
    expect(() => encodeAttestationData({ ...f, checks_bitmap: 1.5 })).toThrow(EncodingError);
    expect(() => encodeAttestationData({ ...f, nav_total_minor: -1n })).toThrow(EncodingError);
    expect(() => encodeAttestationData({ ...f, nav_total_minor: U64_MAX + 1n })).toThrow(EncodingError);
    expect(() => encodeAttestationData({ ...f, asset_id: "bad id" })).toThrow(EncodingError);
  });

  it("decode rejects invalid UTF-8 in strings", () => {
    const f = fixtureFields();
    const good = encodeAttestationData(f);
    const bad = good.slice();
    bad[good.length - 1] = 0xff; // last byte of method_version
    expect(() => decodeAttestationData(bad)).toThrow(EncodingError);
  });
});

describe("SAS attestation account parser", () => {
  const acc = decodeAttestationAccount(fromHex(V.account_hex));

  it("fixture account is 173 + N = 350 bytes", () => {
    expect(fromHex(V.account_hex).length).toBe(173 + 177);
  });

  it("fields match the fixture", () => {
    expect(acc.nonce).toBe(V.derivation.asset_pda);
    expect(acc.credential).toBe(V.derivation.credential);
    expect(acc.schema).toBe(V.derivation.schema);
    expect(toHex(acc.data)).toBe(V.data_hex);
    expect(acc.signer).toBe(V.keys.publisher);
    expect(acc.expiry).toBe(BigInt(V.expiry));
    expect(acc.token_account).toBe("11111111111111111111111111111111");
  });

  it("rejects wrong discriminator and trailing bytes", () => {
    const b = fromHex(V.account_hex);
    const wrong = b.slice();
    wrong[0] = 1;
    expect(() => decodeAttestationAccount(wrong)).toThrow(/discriminator/);
    expect(() => decodeAttestationAccount(concatBytes([b, Uint8Array.of(0)]))).toThrow(EncodingError);
    expect(() => decodeAttestationAccount(b.slice(0, 349))).toThrow(EncodingError);
  });
});
