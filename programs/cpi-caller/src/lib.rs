//! TEST-ONLY program: shows that `require_verified` composes via CPI and that
//! its result (success or GateError) propagates to the caller. Never deployed.

use anchor_lang::prelude::*;
use inquest_gate::cpi::accounts::RequireVerified;
use inquest_gate::program::InquestGate;

declare_id!("EGB9pVWS7Jq1JukKZeunMo8djJkvXB6zfXADmhTe9QxK");

#[program]
pub mod cpi_caller {
    use super::*;

    /// Forwards remaining accounts (the EnclaveRecord in enclave mode 1).
    pub fn verify_via_gate<'info>(
        ctx: Context<'info, VerifyViaGate<'info>>,
        asset_id: String,
    ) -> Result<()> {
        let cpi_ctx = CpiContext::new(
            ctx.accounts.gate_program.key(),
            RequireVerified {
                config: ctx.accounts.config.to_account_info(),
                attestation: ctx.accounts.attestation.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec());
        inquest_gate::cpi::require_verified(cpi_ctx, asset_id)
    }
}

#[derive(Accounts)]
pub struct VerifyViaGate<'info> {
    /// CHECK: validated by the gate.
    pub config: UncheckedAccount<'info>,
    /// CHECK: validated by the gate.
    pub attestation: UncheckedAccount<'info>,
    pub gate_program: Program<'info, InquestGate>,
}
