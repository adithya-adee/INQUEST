//! INQUEST gate program.
//!
//! Constants, account layout, errors, event and the SAS attestation parser
//! are frozen (contract v1). Instructions live in `instructions/`.

pub mod attestation;
pub mod constants;
pub mod error;
pub mod events;
pub mod instructions;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use error::GateError;
pub use events::*;
pub use instructions::*;
pub use state::*;

declare_id!("J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG");

#[program]
pub mod inquest_gate {
    use super::*;

    pub fn init_config(
        ctx: Context<InitConfig>,
        credential: Pubkey,
        schema: Pubkey,
        expected_signer: Pubkey,
        max_tier: u8,
        required_bitmap: u32,
        max_age_secs: i64,
    ) -> Result<()> {
        instructions::init_config_handler(
            ctx,
            credential,
            schema,
            expected_signer,
            max_tier,
            required_bitmap,
            max_age_secs,
        )
    }

    pub fn update_config(
        ctx: Context<UpdateConfig>,
        credential: Pubkey,
        schema: Pubkey,
        expected_signer: Pubkey,
        max_tier: u8,
        required_bitmap: u32,
        max_age_secs: i64,
    ) -> Result<()> {
        instructions::update_config_handler(
            ctx,
            credential,
            schema,
            expected_signer,
            max_tier,
            required_bitmap,
            max_age_secs,
        )
    }

    /// Read-only check that `attestation` is a trusted, fresh PASS for
    /// `asset_id`. Fails with a named GateError otherwise.
    pub fn require_verified(ctx: Context<RequireVerified>, asset_id: String) -> Result<()> {
        instructions::require_verified_handler(ctx, asset_id)
    }

    /// Admin: record a TEE signing key whose hardware attestation document
    /// (SHA-256 = `doc_hash`) was verified off-chain. Doc §15.
    pub fn register_enclave(
        ctx: Context<RegisterEnclave>,
        pubkey: Pubkey,
        platform: u8,
        measurement: [u8; 48],
        doc_hash: [u8; 32],
        expires_at: i64,
    ) -> Result<()> {
        instructions::register_enclave_handler(
            ctx,
            pubkey,
            platform,
            measurement,
            doc_hash,
            expires_at,
        )
    }

    /// Admin: close the EnclaveRecord for `pubkey` (rent to admin).
    pub fn revoke_enclave(ctx: Context<RevokeEnclave>, pubkey: Pubkey) -> Result<()> {
        instructions::revoke_enclave_handler(ctx, pubkey)
    }

    /// Admin: set enclave mode (0 off, 1 EnclaveRecord required) and the
    /// measurement records must carry.
    pub fn set_enclave_policy(
        ctx: Context<SetEnclavePolicy>,
        mode: u8,
        measurement: [u8; 48],
    ) -> Result<()> {
        instructions::set_enclave_policy_handler(ctx, mode, measurement)
    }
}
