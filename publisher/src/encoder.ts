// Schema "inquest-asset" v1 data encoder/decoder (contract §4) and the
// strict SAS Attestation account parser (contract §5).
import { getAddressDecoder, type Address } from "@solana/kit";
import { SAS_ATTESTATION_DISCRIMINATOR, ASSET_ID_RE } from "./constants.js";
import { Reader, concatBytes, i64, u32, u64, u8, utf8, vec, I64_MAX, I64_MIN, U64_MAX } from "./bytes.js";

export interface AttestationFields {
  overall: number; // u8: 1 PASS, 2 FAIL, 3 REVIEW
  tier: number; // u8: 1..=4
  checks_bitmap: number; // u32
  nav_total_minor: bigint; // u64
  as_of: bigint; // i64 unix seconds
  evidence_root: Uint8Array; // exactly 32 bytes
  inputs_hash: Uint8Array; // exactly 32 bytes
  asset_id: string;
  code_hash: string;
  nav_currency: string;
  method_version: string;
}

export class EncodingError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "EncodingError";
  }
}

function validate(f: AttestationFields): void {
  if (!Number.isInteger(f.overall) || f.overall < 1 || f.overall > 3) throw new EncodingError(`overall must be 1..=3, got ${f.overall}`);
  if (!Number.isInteger(f.tier) || f.tier < 1 || f.tier > 4) throw new EncodingError(`tier must be 1..=4, got ${f.tier}`);
  if (!Number.isInteger(f.checks_bitmap) || f.checks_bitmap < 0 || f.checks_bitmap > 0xffff_ffff) throw new EncodingError(`checks_bitmap must be u32`);
  if (typeof f.nav_total_minor !== "bigint" || f.nav_total_minor < 0n || f.nav_total_minor > U64_MAX) throw new EncodingError(`nav_total_minor must be u64 bigint`);
  if (typeof f.as_of !== "bigint" || f.as_of < I64_MIN || f.as_of > I64_MAX) throw new EncodingError(`as_of must be i64 bigint`);
  if (f.evidence_root.length !== 32) throw new EncodingError(`evidence_root must be 32 bytes, got ${f.evidence_root.length}`);
  if (f.inputs_hash.length !== 32) throw new EncodingError(`inputs_hash must be 32 bytes, got ${f.inputs_hash.length}`);
  if (!ASSET_ID_RE.test(f.asset_id)) throw new EncodingError(`asset_id fails charset rule: ${JSON.stringify(f.asset_id)}`);
}

/** Fields -> attestation `data` bytes (LE, u32 length prefixes, schema order). */
export function encodeAttestationData(f: AttestationFields): Uint8Array {
  validate(f);
  return concatBytes([
    u8(f.overall),
    u8(f.tier),
    u32(f.checks_bitmap),
    u64(f.nav_total_minor),
    i64(f.as_of),
    vec(f.evidence_root),
    vec(f.inputs_hash),
    vec(utf8(f.asset_id)),
    vec(utf8(f.code_hash)),
    vec(utf8(f.nav_currency)),
    vec(utf8(f.method_version)),
  ]);
}

/** Strict inverse of encodeAttestationData: hashes must be 32 bytes, no trailing bytes. */
export function decodeAttestationData(data: Uint8Array): AttestationFields {
  try {
    const r = new Reader(data);
    const f: AttestationFields = {
      overall: r.u8(),
      tier: r.u8(),
      checks_bitmap: r.u32(),
      nav_total_minor: r.u64(),
      as_of: r.i64(),
      evidence_root: r.vec(),
      inputs_hash: r.vec(),
      asset_id: r.string(),
      code_hash: r.string(),
      nav_currency: r.string(),
      method_version: r.string(),
    };
    r.end();
    validate(f);
    return f;
  } catch (e) {
    if (e instanceof EncodingError) throw e;
    throw new EncodingError(`malformed attestation data: ${(e as Error).message}`);
  }
}

export interface AttestationAccount {
  nonce: Address;
  credential: Address;
  schema: Address;
  data: Uint8Array;
  signer: Address;
  expiry: bigint;
  token_account: Address;
}

/** Parse a SAS Attestation account (owner check is the caller's job). */
export function decodeAttestationAccount(bytes: Uint8Array): AttestationAccount {
  const a = getAddressDecoder();
  try {
    const r = new Reader(bytes);
    const disc = r.u8();
    if (disc !== SAS_ATTESTATION_DISCRIMINATOR) throw new EncodingError(`discriminator ${disc} != 2`);
    const acc: AttestationAccount = {
      nonce: a.decode(r.bytes(32)),
      credential: a.decode(r.bytes(32)),
      schema: a.decode(r.bytes(32)),
      data: r.vec(),
      signer: a.decode(r.bytes(32)),
      expiry: r.i64(),
      token_account: a.decode(r.bytes(32)),
    };
    r.end();
    return acc;
  } catch (e) {
    if (e instanceof EncodingError) throw e;
    throw new EncodingError(`malformed attestation account: ${(e as Error).message}`);
  }
}
