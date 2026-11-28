use anchor_lang::prelude::*;

/// Gate errors. APPEND-ONLY: Anchor numbers these from 6000 in declaration
/// order, and integrators match on the numeric code. Never reorder or delete.
#[error_code]
pub enum GateError {
    /// 6000
    #[msg("Attestation account is missing, closed, or not owned by SAS")]
    AttestationMissing,
    /// 6001
    #[msg("Attestation address does not match the requested asset")]
    WrongAddress,
    /// 6002
    #[msg("Attestation credential, schema, or signer is not trusted by config")]
    UntrustedIssuer,
    /// 6003
    #[msg("Attestation has expired")]
    Expired,
    /// 6004
    #[msg("Attestation as_of is older than max_age_secs")]
    Stale,
    /// 6005
    #[msg("Attestation asset_id does not match the requested asset")]
    AssetMismatch,
    /// 6006
    #[msg("Verdict is not PASS, tier is too weak, or required checks are missing")]
    ChecksNotPassed,
    /// 6007
    #[msg("Signer is not the config admin")]
    Unauthorized,
    /// 6008
    #[msg("Attestation bytes do not match the inquest-asset v1 layout")]
    MalformedAttestation,
    /// 6009
    #[msg("asset_id must be 1-64 bytes of [A-Z0-9-], starting and ending with [A-Z0-9]")]
    InvalidAssetId,
    /// 6010
    #[msg("Config values are out of range")]
    InvalidConfig,
    /// 6011 — reserved for Level 2 (two-verifier quorum)
    #[msg("Quorum attestations disagree")]
    QuorumMismatch,
    /// 6012
    #[msg("Enclave mode: signer has no valid gate EnclaveRecord")]
    EnclaveNotRegistered,
    /// 6013
    #[msg("Enclave mode: EnclaveRecord measurement does not match config")]
    EnclaveMeasurementMismatch,
    /// 6014
    #[msg("Enclave mode: EnclaveRecord has expired")]
    EnclaveExpired,
    /// 6015
    #[msg("Enclave platform, measurement, expiry, or mode is invalid")]
    InvalidEnclave,
}
