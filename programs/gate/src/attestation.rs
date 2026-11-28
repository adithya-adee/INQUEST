//! Address derivation and byte parsing for SAS attestations carrying
//! schema "inquest-asset" v1. Pure functions: no account access, so they are
//! unit-testable natively and shared by the gate and its tests.
//!
//! The parser is strict on purpose: SAS validates `data` against the schema
//! layout at creation, but it accepts any length for VecU8 fields, so the
//! 32-byte hash lengths and UTF-8 / charset rules are enforced here.

use anchor_lang::prelude::*;

use crate::constants::*;
use crate::error::GateError;

// ---------------------------------------------------------------------------
// Derivations
// ---------------------------------------------------------------------------

/// True when `asset_id` matches `^[A-Z0-9]([A-Z0-9-]{0,62}[A-Z0-9])?$`:
/// 1..=64 bytes of [A-Z0-9-], first and last byte alphanumeric.
pub fn is_valid_asset_id(asset_id: &str) -> bool {
    let b = asset_id.as_bytes();
    let alnum = |c: &u8| c.is_ascii_uppercase() || c.is_ascii_digit();
    match (b.first(), b.last()) {
        (Some(first), Some(last)) => {
            b.len() <= MAX_ASSET_ID_LEN as usize
                && alnum(first)
                && alnum(last)
                && b.iter().all(|c| alnum(c) || *c == b'-')
        }
        _ => false,
    }
}

/// asset_hash = SHA-256(ASSET_HASH_DOMAIN || utf8(asset_id)).
pub fn asset_hash(asset_id: &str) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[ASSET_HASH_DOMAIN, asset_id.as_bytes()]).to_bytes()
}

/// Asset key PDA under the gate program: ["asset", asset_hash]. Never
/// created; used only as the SAS attestation nonce.
pub fn asset_pda(asset_hash: &[u8; 32]) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[ASSET_SEED, asset_hash], &crate::ID)
}

/// SAS attestation PDA: ["attestation", credential, schema, nonce].
pub fn attestation_address(credential: &Pubkey, schema: &Pubkey, nonce: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[
            SAS_ATTESTATION_SEED,
            credential.as_ref(),
            schema.as_ref(),
            nonce.as_ref(),
        ],
        &SAS_PROGRAM_ID,
    )
}

/// SAS credential PDA: ["credential", authority, name].
pub fn credential_address(authority: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[SAS_CREDENTIAL_SEED, authority.as_ref(), CREDENTIAL_NAME],
        &SAS_PROGRAM_ID,
    )
}

/// SAS schema PDA: ["schema", credential, name, version].
pub fn schema_address(credential: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[
            SAS_SCHEMA_SEED,
            credential.as_ref(),
            SCHEMA_NAME,
            &[SCHEMA_VERSION],
        ],
        &SAS_PROGRAM_ID,
    )
}

/// Full chain: asset_id -> attestation address.
pub fn attestation_address_for_asset(
    credential: &Pubkey,
    schema: &Pubkey,
    asset_id: &str,
) -> Pubkey {
    let (nonce, _) = asset_pda(&asset_hash(asset_id));
    attestation_address(credential, schema, &nonce).0
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/// Header and tail of a SAS Attestation account; `data` is borrowed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttestationView<'a> {
    pub nonce: Pubkey,
    pub credential: Pubkey,
    pub schema: Pubkey,
    pub data: &'a [u8],
    pub signer: Pubkey,
    pub expiry: i64,
    pub token_account: Pubkey,
}

/// Decoded schema "inquest-asset" v1 fields.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InquestData<'a> {
    pub overall: u8,
    pub tier: u8,
    pub checks_bitmap: u32,
    pub nav_total_minor: u64,
    pub as_of: i64,
    pub evidence_root: [u8; 32],
    pub inputs_hash: [u8; 32],
    pub asset_id: &'a str,
    pub code_hash: &'a str,
    pub nav_currency: &'a str,
    pub method_version: &'a str,
}

fn malformed() -> Error {
    error!(GateError::MalformedAttestation)
}

fn take(buf: &[u8], off: usize, len: usize) -> Result<&[u8]> {
    let end = off.checked_add(len).ok_or_else(malformed)?;
    buf.get(off..end).ok_or_else(malformed)
}

fn read_u32(buf: &[u8], off: usize) -> Result<u32> {
    Ok(u32::from_le_bytes(take(buf, off, 4)?.try_into().unwrap()))
}

fn read_u64(buf: &[u8], off: usize) -> Result<u64> {
    Ok(u64::from_le_bytes(take(buf, off, 8)?.try_into().unwrap()))
}

fn read_i64(buf: &[u8], off: usize) -> Result<i64> {
    Ok(i64::from_le_bytes(take(buf, off, 8)?.try_into().unwrap()))
}

fn read_pubkey(buf: &[u8], off: usize) -> Result<Pubkey> {
    Ok(Pubkey::new_from_array(
        take(buf, off, 32)?.try_into().unwrap(),
    ))
}

/// u32-length-prefixed bytes; returns (bytes, next offset).
fn read_vec(buf: &[u8], off: usize) -> Result<(&[u8], usize)> {
    let len = read_u32(buf, off)? as usize;
    let start = off + 4;
    let bytes = take(buf, start, len)?;
    Ok((bytes, start + len))
}

fn read_hash32(buf: &[u8], off: usize) -> Result<([u8; 32], usize)> {
    let (bytes, next) = read_vec(buf, off)?;
    let arr: [u8; 32] = bytes.try_into().map_err(|_| malformed())?;
    Ok((arr, next))
}

fn read_str(buf: &[u8], off: usize) -> Result<(&str, usize)> {
    let (bytes, next) = read_vec(buf, off)?;
    let s = core::str::from_utf8(bytes).map_err(|_| malformed())?;
    Ok((s, next))
}

/// Parse raw SAS Attestation account data. Checks the discriminator and that
/// the account is exactly header + data + tail (no trailing bytes).
pub fn parse_attestation(raw: &[u8]) -> Result<AttestationView<'_>> {
    if raw.get(ATT_OFF_DISCRIMINATOR) != Some(&SAS_ATTESTATION_DISCRIMINATOR) {
        return Err(malformed());
    }
    let nonce = read_pubkey(raw, ATT_OFF_NONCE)?;
    let credential = read_pubkey(raw, ATT_OFF_CREDENTIAL)?;
    let schema = read_pubkey(raw, ATT_OFF_SCHEMA)?;
    let (data, tail) = read_vec(raw, ATT_OFF_DATA_LEN)?;
    debug_assert_eq!(ATT_OFF_DATA, ATT_OFF_DATA_LEN + 4);
    let signer = read_pubkey(raw, tail)?;
    let expiry = read_i64(raw, tail + 32)?;
    let token_account = read_pubkey(raw, tail + 40)?;
    if raw.len() != tail + ATT_TAIL_LEN {
        return Err(malformed());
    }
    Ok(AttestationView {
        nonce,
        credential,
        schema,
        data,
        signer,
        expiry,
        token_account,
    })
}

/// Parse attestation `data` as schema "inquest-asset" v1. Strict: hashes must
/// be 32 bytes, strings UTF-8, asset_id must pass `is_valid_asset_id`, and
/// every byte must be consumed.
pub fn parse_inquest_data(data: &[u8]) -> Result<InquestData<'_>> {
    let overall = *data.get(DATA_OFF_OVERALL).ok_or_else(malformed)?;
    let tier = *data.get(DATA_OFF_TIER).ok_or_else(malformed)?;
    let checks_bitmap = read_u32(data, DATA_OFF_CHECKS_BITMAP)?;
    let nav_total_minor = read_u64(data, DATA_OFF_NAV_TOTAL_MINOR)?;
    let as_of = read_i64(data, DATA_OFF_AS_OF)?;
    let (evidence_root, next) = read_hash32(data, DATA_OFF_EVIDENCE_ROOT)?;
    debug_assert_eq!(next, DATA_OFF_INPUTS_HASH);
    let (inputs_hash, next) = read_hash32(data, DATA_OFF_INPUTS_HASH)?;
    debug_assert_eq!(next, DATA_OFF_ASSET_ID);
    let (asset_id, next) = read_str(data, DATA_OFF_ASSET_ID)?;
    let (code_hash, next) = read_str(data, next)?;
    let (nav_currency, next) = read_str(data, next)?;
    let (method_version, next) = read_str(data, next)?;
    if next != data.len() || !is_valid_asset_id(asset_id) {
        return Err(malformed());
    }
    Ok(InquestData {
        overall,
        tier,
        checks_bitmap,
        nav_total_minor,
        as_of,
        evidence_root,
        inputs_hash,
        asset_id,
        code_hash,
        nav_currency,
        method_version,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asset_id_rules() {
        assert!(is_valid_asset_id("INQ-IN-2026-0001"));
        assert!(!is_valid_asset_id(""));
        assert!(!is_valid_asset_id("inq-in-2026-0001"));
        assert!(!is_valid_asset_id("INQ IN"));
        assert!(!is_valid_asset_id("-"));
        assert!(!is_valid_asset_id("-INQ"));
        assert!(!is_valid_asset_id("INQ-"));
        assert!(is_valid_asset_id("A--B"));
        assert!(!is_valid_asset_id(&"A".repeat(65)));
        assert!(is_valid_asset_id(&"A".repeat(64)));
    }

    #[test]
    fn asset_hash_is_domain_tagged() {
        let plain = solana_sha256_hasher::hashv(&[b"INQ-IN-2026-0001"]).to_bytes();
        assert_ne!(asset_hash("INQ-IN-2026-0001"), plain);
        assert_ne!(
            asset_hash("INQ-IN-2026-0001"),
            asset_hash("INQ-IN-2026-0002")
        );
    }

    #[test]
    fn rejects_bad_discriminator_and_truncation() {
        assert!(parse_attestation(&[]).is_err());
        assert!(parse_attestation(&[1u8; 200]).is_err());
        let mut raw = vec![SAS_ATTESTATION_DISCRIMINATOR];
        raw.extend_from_slice(&[0u8; 96]);
        raw.extend_from_slice(&5u32.to_le_bytes()); // claims 5 data bytes, has none
        assert!(parse_attestation(&raw).is_err());
    }
}
