//! Enclave mode admin instructions (doc §15): register_enclave,
//! revoke_enclave, set_enclave_policy. The hardware attestation itself is
//! verified off-chain against `doc_hash`; on-chain enforces registration,
//! measurement and expiry.

use anchor_lang::prelude::*;

use crate::constants::{
    CONFIG_SEED, ENCLAVE_MODE_OFF, ENCLAVE_MODE_RECORD, ENCLAVE_RECORD_VERSION, ENCLAVE_SEED,
    PLATFORM_AMD_SEV_SNP, PLATFORM_AWS_NITRO, PLATFORM_GCP, PLATFORM_INTEL_TDX,
};
use crate::error::GateError;
use crate::events::EnclaveRegistered;
use crate::state::{Config, EnclaveRecord};

#[derive(Accounts)]
#[instruction(pubkey: Pubkey)]
pub struct RegisterEnclave<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ GateError::Unauthorized,
    )]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = admin,
        space = 8 + EnclaveRecord::INIT_SPACE,
        seeds = [ENCLAVE_SEED, pubkey.as_ref()],
        bump,
    )]
    pub enclave: Account<'info, EnclaveRecord>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(pubkey: Pubkey)]
pub struct RevokeEnclave<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ GateError::Unauthorized,
    )]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        close = admin,
        seeds = [ENCLAVE_SEED, pubkey.as_ref()],
        bump = enclave.bump,
    )]
    pub enclave: Account<'info, EnclaveRecord>,
}

#[derive(Accounts)]
pub struct SetEnclavePolicy<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ GateError::Unauthorized,
    )]
    pub config: Account<'info, Config>,
}

fn is_zero(measurement: &[u8; 48]) -> bool {
    measurement.iter().all(|b| *b == 0)
}

pub fn register_enclave_handler(
    ctx: Context<RegisterEnclave>,
    pubkey: Pubkey,
    platform: u8,
    measurement: [u8; 48],
    doc_hash: [u8; 32],
    expires_at: i64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(
        matches!(
            platform,
            PLATFORM_AMD_SEV_SNP | PLATFORM_AWS_NITRO | PLATFORM_GCP | PLATFORM_INTEL_TDX
        ),
        GateError::InvalidEnclave
    );
    require!(!is_zero(&measurement), GateError::InvalidEnclave);
    require!(expires_at > now, GateError::InvalidEnclave);

    ctx.accounts.enclave.set_inner(EnclaveRecord {
        version: ENCLAVE_RECORD_VERSION,
        bump: ctx.bumps.enclave,
        pubkey,
        platform,
        measurement,
        doc_hash,
        registered_at: now,
        expires_at,
    });
    emit!(EnclaveRegistered {
        pubkey,
        platform,
        measurement,
        doc_hash,
        expires_at,
    });
    Ok(())
}

pub fn revoke_enclave_handler(_ctx: Context<RevokeEnclave>, _pubkey: Pubkey) -> Result<()> {
    // `close = admin` refunds the rent and wipes the record.
    Ok(())
}

pub fn set_enclave_policy_handler(
    ctx: Context<SetEnclavePolicy>,
    mode: u8,
    measurement: [u8; 48],
) -> Result<()> {
    match mode {
        ENCLAVE_MODE_OFF => {}
        ENCLAVE_MODE_RECORD => require!(!is_zero(&measurement), GateError::InvalidEnclave),
        _ => return err!(GateError::InvalidEnclave),
    }
    let config = &mut ctx.accounts.config;
    config.enclave_mode = mode;
    config.enclave_measurement = measurement;
    Ok(())
}
