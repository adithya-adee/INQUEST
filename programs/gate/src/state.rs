use anchor_lang::prelude::*;

/// Gate policy. PDA ["config"]. Written by init_config, changed only by
/// `admin` via update_config / set_enclave_policy. Field order is frozen (v1);
/// add new fields by consuming `reserved`, and bump `version`.
#[account]
#[derive(InitSpace)]
pub struct Config {
    /// Layout version (CONFIG_VERSION).
    pub version: u8,
    /// Canonical bump of the config PDA.
    pub bump: u8,
    /// Only key allowed to call update_config.
    pub admin: Pubkey,
    /// Trusted SAS credential.
    pub credential: Pubkey,
    /// Trusted SAS schema ("inquest-asset" v1 under `credential`).
    pub schema: Pubkey,
    /// Attestation `signer` must equal this key (publisher; later: enclave key).
    pub expected_signer: Pubkey,
    /// Weakest tier accepted (1 strongest .. 4 weakest).
    pub max_tier: u8,
    /// Bits that must be set in checks_bitmap (bit n-1 = check Cn).
    pub required_bitmap: u32,
    /// Maximum age of `as_of` in seconds.
    pub max_age_secs: i64,
    /// 0 = off, 1 = signer needs a gate EnclaveRecord, 2 = reserved (SCC).
    pub enclave_mode: u8,
    /// Measurement the signer's EnclaveRecord must carry when mode = 1.
    pub enclave_measurement: [u8; 48],
    /// Room for Level 2 (second credential + signer) without a realloc.
    pub reserved: [u8; 15],
}

/// A TEE-generated signing key whose hardware attestation was verified
/// off-chain. PDA ["enclave", pubkey]. Created by register_enclave, closed
/// by revoke_enclave. Field meanings mirror SCC AttestedSignerAccountV2.
#[account]
#[derive(InitSpace)]
pub struct EnclaveRecord {
    /// Layout version (ENCLAVE_RECORD_VERSION).
    pub version: u8,
    /// Canonical bump of the record PDA.
    pub bump: u8,
    /// Enclave signing key (= attestation signer).
    pub pubkey: Pubkey,
    /// TEE platform: 1 AMD SEV-SNP, 2 AWS Nitro, 3 GCP, 5 Intel TDX.
    pub platform: u8,
    /// SHA-384 launch measurement / PCR0.
    pub measurement: [u8; 48],
    /// SHA-256 of the raw hardware attestation document (verify off-chain).
    pub doc_hash: [u8; 32],
    /// Unix seconds at registration.
    pub registered_at: i64,
    /// Unix seconds; the record is rejected from this instant on.
    pub expires_at: i64,
}
