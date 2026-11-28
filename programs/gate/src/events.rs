use anchor_lang::prelude::*;

/// Emitted by require_verified on success. APPEND-ONLY field order.
#[event]
pub struct Verified {
    pub asset_hash: [u8; 32],
    pub attestation: Pubkey,
    pub tier: u8,
    pub checks_bitmap: u32,
    pub nav_total_minor: u64,
    pub nav_currency: String,
    pub as_of: i64,
    pub expiry: i64,
    pub evidence_root: [u8; 32],
    pub inputs_hash: [u8; 32],
}

/// Emitted by register_enclave. APPEND-ONLY field order.
#[event]
pub struct EnclaveRegistered {
    pub pubkey: Pubkey,
    pub platform: u8,
    pub measurement: [u8; 48],
    pub doc_hash: [u8; 32],
    pub expires_at: i64,
}
