//! INQUEST gate program.
//!
//! Step 1 (contract): constants, account layout, errors, event, and the SAS
//! attestation parser are frozen here. Instructions (init_config,
//! update_config, require_verified) land in step 2.

pub mod attestation;
pub mod constants;
pub mod error;
pub mod events;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use error::GateError;
pub use events::*;
pub use state::*;

declare_id!("J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG");

#[program]
pub mod inquest_gate {}
