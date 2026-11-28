use anchor_lang::prelude::*;

use crate::constants::{CONFIG_SEED, CONFIG_VERSION, ENCLAVE_MODE_OFF};
use crate::error::GateError;
use crate::program::InquestGate;
use crate::state::Config;

/// One-time Config creation. Only the gate's upgrade authority may call it:
/// Config is a singleton, so an open init_config would let anyone front-run
/// the deployer and own the policy. `program` must be this program (an
/// upgradeable deploy), `program_data` its ProgramData account, and `admin`
/// the upgrade authority recorded there. A program deployed `--final` (no
/// upgrade authority) can never be initialised.
#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + Config::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump,
    )]
    pub config: Account<'info, Config>,
    #[account(
        constraint = program.programdata_address()? == Some(program_data.key())
            @ GateError::Unauthorized,
    )]
    pub program: Program<'info, InquestGate>,
    #[account(
        constraint = program_data.upgrade_authority_address == Some(admin.key())
            @ GateError::Unauthorized,
    )]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

pub fn init_config_handler(
    ctx: Context<InitConfig>,
    credential: Pubkey,
    schema: Pubkey,
    expected_signer: Pubkey,
    max_tier: u8,
    required_bitmap: u32,
    max_age_secs: i64,
) -> Result<()> {
    super::validate_config(max_tier, max_age_secs)?;
    ctx.accounts.config.set_inner(Config {
        version: CONFIG_VERSION,
        bump: ctx.bumps.config,
        admin: ctx.accounts.admin.key(),
        credential,
        schema,
        expected_signer,
        max_tier,
        required_bitmap,
        max_age_secs,
        enclave_mode: ENCLAVE_MODE_OFF,
        enclave_measurement: [0u8; 48],
        reserved: [0u8; 15],
    });
    Ok(())
}
