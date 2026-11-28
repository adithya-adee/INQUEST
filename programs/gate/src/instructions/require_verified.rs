use anchor_lang::prelude::*;

use crate::attestation::{
    asset_hash, attestation_address_for_asset, is_valid_asset_id, parse_attestation,
    parse_inquest_data,
};
use crate::constants::{
    ATT_OFF_DISCRIMINATOR, CONFIG_SEED, ENCLAVE_MODE_RECORD, ENCLAVE_SEED, MAX_FUTURE_SKEW_SECS,
    OVERALL_PASS, SAS_ATTESTATION_DISCRIMINATOR, SAS_PROGRAM_ID, TIER_STRONGEST,
};
use crate::error::GateError;
use crate::events::Verified;
use crate::state::{Config, EnclaveRecord};

/// Read-only: no signer, no writable accounts, so any program can CPI it.
#[derive(Accounts)]
pub struct RequireVerified<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: validated byte-by-byte in the handler (owner, address, issuer,
    /// layout), in the order fixed by docs/contract/onchain-v1.md §7.
    pub attestation: UncheckedAccount<'info>,
}

pub fn require_verified_handler(ctx: Context<RequireVerified>, asset_id: String) -> Result<()> {
    let config = &ctx.accounts.config;
    let info = ctx.accounts.attestation.to_account_info();

    // 0. asset_id charset.
    require!(is_valid_asset_id(&asset_id), GateError::InvalidAssetId);

    // 1. Exists, owned by SAS, is an Attestation. A closed account has no
    //    lamports, no data and the system program as owner.
    let raw = info.try_borrow_data()?;
    require!(
        info.owner == &SAS_PROGRAM_ID
            && info.lamports() > 0
            && raw.get(ATT_OFF_DISCRIMINATOR) == Some(&SAS_ATTESTATION_DISCRIMINATOR),
        GateError::AttestationMissing
    );

    // 2. Address re-derived from asset_id: the only asset binding.
    require_keys_eq!(
        info.key(),
        attestation_address_for_asset(&config.credential, &config.schema, &asset_id),
        GateError::WrongAddress
    );

    // 3. Issuer: header must parse, then credential/schema/signer must match.
    let view = parse_attestation(&raw)?;
    require!(
        view.credential == config.credential
            && view.schema == config.schema
            && view.signer == config.expected_signer,
        GateError::UntrustedIssuer
    );

    // 3b. Enclave mode (doc §15): the signer must have a live EnclaveRecord
    //     with the configured measurement, passed as remaining_accounts[0].
    //     Mode 0 ignores remaining accounts entirely.
    if config.enclave_mode == ENCLAVE_MODE_RECORD {
        let record = load_enclave_record(ctx.remaining_accounts.first(), &view.signer)?;
        require!(
            record.measurement == config.enclave_measurement,
            GateError::EnclaveMeasurementMismatch
        );
        require!(
            Clock::get()?.unix_timestamp < record.expires_at,
            GateError::EnclaveExpired
        );
    }

    // 4. Strict data layout.
    let data = parse_inquest_data(view.data)?;

    // 5. Freshness. as_of must be neither too old nor in the future (beyond
    //    MAX_FUTURE_SKEW_SECS), or max_age_secs could be bypassed.
    let now = Clock::get()?.unix_timestamp;
    require!(view.expiry != 0 && now <= view.expiry, GateError::Expired);
    require!(
        now.saturating_sub(data.as_of) <= config.max_age_secs
            && data.as_of <= now.saturating_add(MAX_FUTURE_SKEW_SECS),
        GateError::Stale
    );

    // 6. Asset binding inside the data.
    require!(data.asset_id == asset_id, GateError::AssetMismatch);

    // 7. Verdict and policy. Tier must be a real tier (1..=max_tier).
    require!(
        data.overall == OVERALL_PASS
            && data.tier >= TIER_STRONGEST
            && data.tier <= config.max_tier
            && data.checks_bitmap & config.required_bitmap == config.required_bitmap,
        GateError::ChecksNotPassed
    );

    emit!(Verified {
        asset_hash: asset_hash(&asset_id),
        attestation: info.key(),
        tier: data.tier,
        checks_bitmap: data.checks_bitmap,
        nav_total_minor: data.nav_total_minor,
        nav_currency: data.nav_currency.to_string(),
        as_of: data.as_of,
        expiry: view.expiry,
        evidence_root: data.evidence_root,
        inputs_hash: data.inputs_hash,
    });
    Ok(())
}

/// Check 3b account validation. Any of: missing, not owned by the gate,
/// wrong discriminator / undecodable, or not at PDA(["enclave", signer])
/// fails as EnclaveNotRegistered. A revoked record is closed, so it fails
/// the owner check.
fn load_enclave_record(info: Option<&AccountInfo>, signer: &Pubkey) -> Result<EnclaveRecord> {
    let info = info.ok_or(GateError::EnclaveNotRegistered)?;
    require!(info.owner == &crate::ID, GateError::EnclaveNotRegistered);
    let record = {
        let data = info
            .try_borrow_data()
            .map_err(|_| GateError::EnclaveNotRegistered)?;
        EnclaveRecord::try_deserialize(&mut &data[..])
            .map_err(|_| GateError::EnclaveNotRegistered)?
    };
    // The stored bump is trustworthy: only register_enclave can create a
    // gate-owned EnclaveRecord, and it uses the canonical bump.
    let expected = Pubkey::create_program_address(
        &[ENCLAVE_SEED, signer.as_ref(), &[record.bump]],
        &crate::ID,
    )
    .map_err(|_| GateError::EnclaveNotRegistered)?;
    require!(
        info.key() == expected && record.pubkey == *signer,
        GateError::EnclaveNotRegistered
    );
    Ok(record)
}
