// Frozen on-chain contract constants (docs/contract/onchain-v1.md).
// Mirrors programs/gate/src/constants.rs; do not change after the freeze.
import { address, type Address } from "@solana/kit";

export const SAS_PROGRAM_ID: Address = address("22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG");
export const SAS_EVENT_AUTHORITY: Address = address("DzSpKpST2TSyrxokMXchFz3G2yn5WEGoxzpGEUDjCX4g");
export const GATE_PROGRAM_ID: Address = address("J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG");
export const SYSTEM_PROGRAM_ID: Address = address("11111111111111111111111111111111");

export const CONFIG_SEED = "config";
export const ASSET_SEED = "asset";
// Single source: packages/core (re-exported for callers of /publisher).
export { ASSET_HASH_DOMAIN } from "../../packages/core/src/hash.js";
export const MAX_ASSET_ID_LEN = 64;
export const ASSET_ID_RE = /^[A-Z0-9](?:[A-Z0-9-]{0,62}[A-Z0-9])?$/;

export const SAS_CREDENTIAL_SEED = "credential";
export const SAS_SCHEMA_SEED = "schema";
export const SAS_ATTESTATION_SEED = "attestation";
export const SAS_ATTESTATION_DISCRIMINATOR = 2;

export const CREDENTIAL_NAME = "inquest";
export const SCHEMA_NAME = "inquest-asset";
export const SCHEMA_VERSION = 1;
export const SCHEMA_DESCRIPTION =
  "INQUEST verified asset: verdict, NAV, evidence root, input and code hashes";
/** SAS layout type codes: U8, U8, U32, U64, I64, VecU8, VecU8, String x4. */
export const SCHEMA_LAYOUT: readonly number[] = [0, 0, 2, 3, 8, 13, 13, 12, 12, 12, 12];
export const SCHEMA_FIELD_NAMES: readonly string[] = [
  "overall",
  "tier",
  "checks_bitmap",
  "nav_total_minor",
  "as_of",
  "evidence_root",
  "inputs_hash",
  "asset_id",
  "code_hash",
  "nav_currency",
  "method_version",
];

export const OVERALL_PASS = 1;
export const OVERALL_FAIL = 2;
export const OVERALL_REVIEW = 3;
export const TIER_STRONGEST = 1;
export const TIER_WEAKEST = 4;
