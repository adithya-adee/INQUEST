import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { address, createKeyPairSignerFromPrivateKeyBytes, type Address, type KeyPairSigner } from "@solana/kit";
import { fromHex, type AttestationFields } from "../src/index.js";

export interface Vector {
  account_hex: string;
  data_hex: string;
  derivation: {
    asset_hash_domain: string;
    asset_hash_hex: string;
    asset_id: string;
    asset_pda: string;
    attestation: string;
    credential: string;
    schema: string;
  };
  expiry: number;
  fields: {
    as_of: number;
    asset_id: string;
    checks_bitmap: number;
    code_hash: string;
    evidence_root_hex: string;
    inputs_hash_hex: string;
    method_version: string;
    nav_currency: string;
    nav_total_minor: string;
    overall: number;
    tier: number;
  };
  keys: { admin: string; publisher: string };
  programs: { gate: string; sas: string };
  schema: { credential_name: string; field_names: string[]; layout: number[]; name: string; version: number };
  version: string;
}

export const SAS_SO = fileURLToPath(new URL("../../programs/gate/tests/fixtures/sas.so", import.meta.url));

export const V: Vector = JSON.parse(
  readFileSync(new URL("../../fixtures/vectors/attestation.json", import.meta.url), "utf8"),
) as Vector;

export const A = (s: string): Address => address(s);

export function fixtureFields(): AttestationFields {
  const f = V.fields;
  return {
    overall: f.overall,
    tier: f.tier,
    checks_bitmap: f.checks_bitmap,
    nav_total_minor: BigInt(f.nav_total_minor),
    as_of: BigInt(f.as_of),
    evidence_root: fromHex(f.evidence_root_hex),
    inputs_hash: fromHex(f.inputs_hash_hex),
    asset_id: f.asset_id,
    code_hash: f.code_hash,
    nav_currency: f.nav_currency,
    method_version: f.method_version,
  };
}

/** NAV block with the fixture currency and the given total (units fixed at 1000). */
export function fixtureNav(total: number = Number(V.fields.nav_total_minor)): Record<string, unknown> {
  return {
    currency: V.fields.nav_currency,
    total_minor: total,
    units: 1000,
    per_unit_minor: Math.trunc(total / 1000),
    remainder_minor: Math.abs(total % 1000),
    fx_rate_e8: 100_000_000,
  };
}

/** A core-valid PASS report equivalent to the fixture fields. */
export function fixtureReport(): Record<string, unknown> {
  const f = V.fields;
  return {
    schema_version: "inquest-report-v1",
    asset_id: f.asset_id,
    asset_hash: createHash("sha256").update(f.asset_id, "utf8").digest("hex"),
    pack_id: "pk_fixture",
    overall: "PASS",
    tier: f.tier,
    checks_bitmap: f.checks_bitmap,
    checks: [],
    nav: fixtureNav(),
    as_of: f.as_of,
    expires_at: V.expiry,
    method_version: f.method_version,
    evidence_root: f.evidence_root_hex,
    inputs_hash: f.inputs_hash_hex,
    code_hash: f.code_hash,
    unresolved: [],
    // fields the publisher ignores must be tolerated
    extra: { anything: true },
  };
}

/** A core-valid FAIL / REVIEW report for the fixture asset. */
export function fixtureVerdict(overall: "FAIL" | "REVIEW"): Record<string, unknown> {
  return { ...fixtureReport(), overall };
}

/** Test-only keys from fixed seeds (never funded). */
export async function testKeys(): Promise<{ admin: KeyPairSigner; publisher: KeyPairSigner }> {
  return {
    admin: await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(0xa1)),
    publisher: await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(0xb2)),
  };
}
