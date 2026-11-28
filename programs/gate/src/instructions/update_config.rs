use anchor_lang::prelude::*;

use crate::constants::CONFIG_SEED;
use crate::error::GateError;
use crate::state::Config;

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ GateError::Unauthorized,
    )]
    pub config: Account<'info, Config>,
}

pub fn update_config_handler(
    ctx: Context<UpdateConfig>,
    credential: Pubkey,
    schema: Pubkey,
    expected_signer: Pubkey,
    max_tier: u8,
    required_bitmap: u32,
    max_age_secs: i64,
) -> Result<()> {
    super::validate_config(max_tier, max_age_secs)?;
    let config = &mut ctx.accounts.config;
    config.credential = credential;
    config.schema = schema;
    config.expected_signer = expected_signer;
    config.max_tier = max_tier;
    config.required_bitmap = required_bitmap;
    config.max_age_secs = max_age_secs;
    Ok(())
}
