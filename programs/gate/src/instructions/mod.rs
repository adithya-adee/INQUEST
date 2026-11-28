pub mod enclave;
pub mod init_config;
pub mod require_verified;
pub mod update_config;

pub use enclave::*;
pub use init_config::*;
pub use require_verified::*;
pub use update_config::*;

use anchor_lang::prelude::*;

use crate::constants::{TIER_STRONGEST, TIER_WEAKEST};
use crate::error::GateError;

/// Shared range checks for init_config and update_config.
pub(crate) fn validate_config(max_tier: u8, max_age_secs: i64) -> Result<()> {
    require!(
        (TIER_STRONGEST..=TIER_WEAKEST).contains(&max_tier),
        GateError::InvalidConfig
    );
    require!(max_age_secs > 0, GateError::InvalidConfig);
    Ok(())
}
