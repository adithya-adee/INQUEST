//! Frozen on-chain contract constants (inquest on-chain contract v1).
//! See docs/contract/onchain-v1.md. Changing any value here after the freeze
//! changes addresses or byte layouts and needs both engineers' sign-off.

use anchor_lang::prelude::*;

// ---------------------------------------------------------------------------
// Gate PDA seeds
// ---------------------------------------------------------------------------

/// Config PDA: ["config"]
#[constant]
pub const CONFIG_SEED: &[u8] = b"config";

/// Asset key PDA (used as the SAS attestation nonce): ["asset", asset_hash]
#[constant]
pub const ASSET_SEED: &[u8] = b"asset";

/// Domain tag prepended to asset_id before hashing:
/// asset_hash = SHA-256(ASSET_HASH_DOMAIN || utf8(asset_id))
#[constant]
pub const ASSET_HASH_DOMAIN: &[u8] = b"inquest:asset:v1";

/// Layout version stored in Config.version.
#[constant]
pub const CONFIG_VERSION: u8 = 1;

/// asset_id rules: 1..=64 bytes of [A-Z0-9-].
#[constant]
pub const MAX_ASSET_ID_LEN: u8 = 64;

// ---------------------------------------------------------------------------
// Solana Attestation Service (external, immutable for us)
// ---------------------------------------------------------------------------

/// SAS program (same ID on mainnet and devnet).
pub const SAS_PROGRAM_ID: Pubkey = pubkey!("22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG");

/// SAS attestation PDA: ["attestation", credential, schema, nonce]
#[constant]
pub const SAS_ATTESTATION_SEED: &[u8] = b"attestation";
/// SAS credential PDA: ["credential", authority, name]
#[constant]
pub const SAS_CREDENTIAL_SEED: &[u8] = b"credential";
/// SAS schema PDA: ["schema", credential, name, version_u8]
#[constant]
pub const SAS_SCHEMA_SEED: &[u8] = b"schema";

/// SAS account discriminator for Attestation accounts (first byte).
#[constant]
pub const SAS_ATTESTATION_DISCRIMINATOR: u8 = 2;

/// SAS event authority PDA (needed by CloseAttestation).
pub const SAS_EVENT_AUTHORITY: Pubkey = pubkey!("DzSpKpST2TSyrxokMXchFz3G2yn5WEGoxzpGEUDjCX4g");

/// INQUEST credential and schema names.
#[constant]
pub const CREDENTIAL_NAME: &[u8] = b"inquest";
#[constant]
pub const SCHEMA_NAME: &[u8] = b"inquest-asset";
#[constant]
pub const SCHEMA_VERSION: u8 = 1;

/// SAS schema description; part of the immutable CreateSchema bytes.
#[constant]
pub const SCHEMA_DESCRIPTION: &[u8] =
    b"INQUEST verified asset: verdict, NAV, evidence root, input and code hashes";

/// SAS layout type codes for schema "inquest-asset" v1, in field order:
/// U8, U8, U32, U64, I64, VecU8, VecU8, String, String, String, String
#[constant]
pub const SCHEMA_LAYOUT: [u8; 11] = [0, 0, 2, 3, 8, 13, 13, 12, 12, 12, 12];

/// Field names for schema "inquest-asset" v1 (same order as SCHEMA_LAYOUT).
pub const SCHEMA_FIELD_NAMES: [&str; 11] = [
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

// ---------------------------------------------------------------------------
// Attestation account byte offsets (SAS layout)
// disc u8 | nonce 32 | credential 32 | schema 32 | data_len u32 | data N
// | signer 32 | expiry i64 | token_account 32
// ---------------------------------------------------------------------------

pub const ATT_OFF_DISCRIMINATOR: usize = 0;
pub const ATT_OFF_NONCE: usize = 1;
pub const ATT_OFF_CREDENTIAL: usize = 33;
pub const ATT_OFF_SCHEMA: usize = 65;
pub const ATT_OFF_DATA_LEN: usize = 97;
pub const ATT_OFF_DATA: usize = 101;
/// Bytes after `data`: signer 32 + expiry 8 + token_account 32.
pub const ATT_TAIL_LEN: usize = 72;

// ---------------------------------------------------------------------------
// INQUEST data byte offsets (inside attestation `data`)
// ---------------------------------------------------------------------------

pub const DATA_OFF_OVERALL: usize = 0;
pub const DATA_OFF_TIER: usize = 1;
pub const DATA_OFF_CHECKS_BITMAP: usize = 2;
pub const DATA_OFF_NAV_TOTAL_MINOR: usize = 6;
pub const DATA_OFF_AS_OF: usize = 14;
pub const DATA_OFF_EVIDENCE_ROOT: usize = 22; // u32 len (= 32) + 32 bytes
pub const DATA_OFF_INPUTS_HASH: usize = 58; // u32 len (= 32) + 32 bytes
pub const DATA_OFF_ASSET_ID: usize = 94; // first variable-length string

// ---------------------------------------------------------------------------
// Verdict and tier values
// ---------------------------------------------------------------------------

#[constant]
pub const OVERALL_PASS: u8 = 1;
#[constant]
pub const OVERALL_FAIL: u8 = 2;
#[constant]
pub const OVERALL_REVIEW: u8 = 3;

/// Tier 1 is strongest, 4 is weakest.
#[constant]
pub const TIER_STRONGEST: u8 = 1;
#[constant]
pub const TIER_WEAKEST: u8 = 4;

/// Maximum seconds `as_of` may lie in the future (clock skew allowance).
#[constant]
pub const MAX_FUTURE_SKEW_SECS: i64 = 300;

// ---------------------------------------------------------------------------
// Enclave mode (doc §15). Platform tags and measurement size mirror Solana
// Confidential Compute's AttestedSignerAccountV2 so the record can be swapped
// for it later (mode 2).
// ---------------------------------------------------------------------------

/// EnclaveRecord PDA: ["enclave", enclave_pubkey]
#[constant]
pub const ENCLAVE_SEED: &[u8] = b"enclave";

/// Layout version stored in EnclaveRecord.version.
#[constant]
pub const ENCLAVE_RECORD_VERSION: u8 = 1;

/// Measurement size: SHA-384 launch digest (SEV-SNP) / PCR0 (Nitro).
#[constant]
pub const ENCLAVE_MEASUREMENT_LEN: u8 = 48;

/// Config.enclave_mode: attestation signer is not checked against a record.
#[constant]
pub const ENCLAVE_MODE_OFF: u8 = 0;
/// Config.enclave_mode: signer must have a live gate EnclaveRecord.
#[constant]
pub const ENCLAVE_MODE_RECORD: u8 = 1;
/// Config.enclave_mode: reserved for SCC AttestedSignerAccountV2 (not accepted yet).
#[constant]
pub const ENCLAVE_MODE_SCC: u8 = 2;

/// EnclaveRecord.platform tags (SCC enclave_type values).
#[constant]
pub const PLATFORM_AMD_SEV_SNP: u8 = 1;
#[constant]
pub const PLATFORM_AWS_NITRO: u8 = 2;
#[constant]
pub const PLATFORM_GCP: u8 = 3;
#[constant]
pub const PLATFORM_INTEL_TDX: u8 = 5;
