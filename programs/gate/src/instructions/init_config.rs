use anchor_lang::prelude::*;

use crate::constants::{CONFIG_SEED, CONFIG_VERSION, ENCLAVE_MODE_OFF};
use crate::state::Config;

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
