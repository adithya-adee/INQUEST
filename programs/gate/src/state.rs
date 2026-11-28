use anchor_lang::prelude::*;

/// Gate policy. PDA ["config"]. Written by init_config, changed only by
/// `admin` via update_config. Field order is frozen (v1); add new fields by
/// consuming `reserved`, and bump `version`.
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
    /// Room for Level 2 (second credential + signer) without a realloc.
    pub reserved: [u8; 64],
}
