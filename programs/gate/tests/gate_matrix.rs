//! Step 2 gate matrix: init_config / update_config / require_verified against
//! the real SAS binary in LiteSVM. Every failure asserts the exact error code
//! and every check also has a passing counterpart.
//!
//! Needs `anchor build` first (loads target/deploy/{inquest_gate,cpi_caller}.so).

// LiteSVM's FailedTransactionMetadata is large; fine in tests.
#![allow(clippy::result_large_err)]

mod common;

use anchor_lang::{
    prelude::{AccountMeta, Pubkey},
    solana_program::{instruction::Instruction, system_program},
    AnchorDeserialize, Discriminator, InstructionData, ToAccountMetas,
};
use base64::Engine;
use common::*;
use inquest_gate::{attestation as att, constants::*, GateError, Verified};
use litesvm::types::{FailedTransactionMetadata, TransactionMetadata};
use solana_instruction_error::InstructionError;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction_error::TransactionError;

const GATE_SO: &[u8] = include_bytes!(concat!(
    env!("CARGO_TARGET_TMPDIR"),
    "/../deploy/inquest_gate.so"
));
const CPI_CALLER_SO: &[u8] = include_bytes!(concat!(
    env!("CARGO_TARGET_TMPDIR"),
    "/../deploy/cpi_caller.so"
));
/// TEST-ONLY program (programs/cpi-caller); must match its declare_id!.
const CPI_CALLER_ID: Pubkey =
    anchor_lang::prelude::pubkey!("EGB9pVWS7Jq1JukKZeunMo8djJkvXB6zfXADmhTe9QxK");

const OTHER_ASSET_ID: &str = "INQ-IN-2026-0002";
const REQUIRED: u32 = 0b0111_1111; // C01..C07
const MAX_TIER: u8 = 4;
const MAX_AGE: i64 = 30 * 24 * 3600;

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct Policy {
    credential: Pubkey,
    schema: Pubkey,
    expected_signer: Pubkey,
    max_tier: u8,
    required_bitmap: u32,
    max_age_secs: i64,
}

struct Gate {
    env: Env,
    caller: Keypair,
    config: Pubkey,
}

fn config_pda() -> Pubkey {
    Pubkey::find_program_address(&[CONFIG_SEED], &inquest_gate::ID).0
}

/// SAS + gate + cpi-caller loaded, credential/schema created, no config yet.
/// The gate is an upgradeable program whose upgrade authority is `admin`.
fn gate_without_config() -> Gate {
    let mut env = setup();
    let admin = env.admin.pubkey();
    add_upgradeable_program(&mut env.svm, &inquest_gate::ID, GATE_SO, Some(&admin));
    env.svm.add_program(CPI_CALLER_ID, CPI_CALLER_SO).unwrap();
    let caller = Keypair::new_from_array([0xC0; 32]);
    env.svm.airdrop(&caller.pubkey(), 1_000_000_000).unwrap();
    Gate {
        env,
        caller,
        config: config_pda(),
    }
}

/// Gate with the default demo policy initialised by admin.
fn gate() -> Gate {
    let mut g = gate_without_config();
    let p = g.default_policy();
    g.init_config(&p).expect("init_config");
    g
}

impl Gate {
    fn default_policy(&self) -> Policy {
        Policy {
            credential: self.env.credential,
            schema: self.env.schema,
            expected_signer: self.env.publisher.pubkey(),
            max_tier: MAX_TIER,
            required_bitmap: REQUIRED,
            max_age_secs: MAX_AGE,
        }
    }

    /// init_config signed by `admin`, passing `program` / `program_data` as
    /// the upgrade-authority proof accounts.
    fn init_config_with(
        &mut self,
        admin: &Keypair,
        program: Pubkey,
        program_data: Pubkey,
        p: &Policy,
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let ix = Instruction {
            program_id: inquest_gate::ID,
            accounts: inquest_gate::accounts::InitConfig {
                admin: admin.pubkey(),
                config: self.config,
                program,
                program_data,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: inquest_gate::instruction::InitConfig {
                credential: p.credential,
                schema: p.schema,
                expected_signer: p.expected_signer,
                max_tier: p.max_tier,
                required_bitmap: p.required_bitmap,
                max_age_secs: p.max_age_secs,
            }
            .data(),
        };
        send_meta(&mut self.env.svm, &[ix], admin, &[admin])
    }

    /// init_config signed by `admin` with the gate's own Program + ProgramData.
    fn init_config_as(
        &mut self,
        admin: &Keypair,
        p: &Policy,
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let pd = program_data_address(&inquest_gate::ID);
        self.init_config_with(admin, inquest_gate::ID, pd, p)
    }

    fn init_config(
        &mut self,
        p: &Policy,
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let admin = self.env.admin.insecure_clone();
        self.init_config_as(&admin, p)
    }

    fn update_config_as(
        &mut self,
        admin: &Keypair,
        p: &Policy,
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let ix = Instruction {
            program_id: inquest_gate::ID,
            accounts: inquest_gate::accounts::UpdateConfig {
                admin: admin.pubkey(),
                config: self.config,
            }
            .to_account_metas(None),
            data: inquest_gate::instruction::UpdateConfig {
                credential: p.credential,
                schema: p.schema,
                expected_signer: p.expected_signer,
                max_tier: p.max_tier,
                required_bitmap: p.required_bitmap,
                max_age_secs: p.max_age_secs,
            }
            .data(),
        };
        send_meta(&mut self.env.svm, &[ix], admin, &[admin])
    }

    fn update_config(&mut self, p: &Policy) {
        let admin = self.env.admin.insecure_clone();
        self.update_config_as(&admin, p).expect("update_config");
    }

    fn config_state(&self) -> inquest_gate::Config {
        let acct = self.env.svm.get_account(&self.config).expect("config");
        assert_eq!(&acct.data[..8], inquest_gate::Config::DISCRIMINATOR);
        inquest_gate::Config::deserialize(&mut &acct.data[8..]).unwrap()
    }

    fn require_verified_ix(&self, attestation: &Pubkey, asset_id: &str) -> Instruction {
        Instruction {
            program_id: inquest_gate::ID,
            accounts: inquest_gate::accounts::RequireVerified {
                config: self.config,
                attestation: *attestation,
            }
            .to_account_metas(None),
            data: inquest_gate::instruction::RequireVerified {
                asset_id: asset_id.into(),
            }
            .data(),
        }
    }

    fn verify(
        &mut self,
        attestation: &Pubkey,
        asset_id: &str,
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let ix = self.require_verified_ix(attestation, asset_id);
        let c = self.caller.insecure_clone();
        send_meta(&mut self.env.svm, &[ix], &c, &[&c])
    }

    fn verify_via_cpi(
        &mut self,
        attestation: &Pubkey,
        asset_id: &str,
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        // Anchor instruction discriminator: sha256("global:<name>")[..8].
        let mut data =
            solana_sha256_hasher::hashv(&[b"global:verify_via_gate"]).to_bytes()[..8].to_vec();
        data.extend_from_slice(&(asset_id.len() as u32).to_le_bytes());
        data.extend_from_slice(asset_id.as_bytes());
        let ix = Instruction {
            program_id: CPI_CALLER_ID,
            accounts: vec![
                AccountMeta::new_readonly(self.config, false),
                AccountMeta::new_readonly(*attestation, false),
                AccountMeta::new_readonly(inquest_gate::ID, false),
            ],
            data,
        };
        let c = self.caller.insecure_clone();
        send_meta(&mut self.env.svm, &[ix], &c, &[&c])
    }

    /// Publish `fields` at the attestation address for `address_asset_id`
    /// (normally the same as fields.asset_id).
    fn publish_at(&mut self, address_asset_id: &str, fields: &Fields, expiry: i64) -> Pubkey {
        let (nonce, _) = att::asset_pda(&att::asset_hash(address_asset_id));
        let (attestation, _) =
            att::attestation_address(&self.env.credential, &self.env.schema, &nonce);
        let ix = create_attestation_ix(&self.env, &nonce, &attestation, &encode(fields), expiry);
        let p = self.env.publisher.insecure_clone();
        send(&mut self.env.svm, &[ix], &p, &[&p]).expect("SAS create");
        attestation
    }

    fn publish(&mut self, fields: &Fields) -> Pubkey {
        let id = fields.asset_id.clone();
        self.publish_at(&id, fields, EXPIRES_AT)
    }

    fn revoke(&mut self, attestation: &Pubkey) {
        let ix = close_attestation_ix(&self.env, attestation);
        let p = self.env.publisher.insecure_clone();
        send(&mut self.env.svm, &[ix], &p, &[&p]).expect("SAS close");
    }
}

fn gate_code(e: GateError) -> u32 {
    6000 + e as u32
}

#[track_caller]
fn assert_custom(res: Result<TransactionMetadata, FailedTransactionMetadata>, code: u32) {
    match res {
        Ok(meta) => panic!(
            "expected Custom({code}), got success; logs: {:#?}",
            meta.logs
        ),
        Err(f) => assert_eq!(
            f.err,
            TransactionError::InstructionError(0, InstructionError::Custom(code)),
            "logs: {:#?}",
            f.meta.logs
        ),
    }
}

#[track_caller]
fn assert_gate_err(res: Result<TransactionMetadata, FailedTransactionMetadata>, e: GateError) {
    assert_custom(res, gate_code(e));
}

#[track_caller]
fn assert_ok(res: Result<TransactionMetadata, FailedTransactionMetadata>) -> TransactionMetadata {
    match res {
        Ok(meta) => meta,
        Err(f) => panic!(
            "expected success, got {:?}; logs: {:#?}",
            f.err, f.meta.logs
        ),
    }
}

/// Decode the single Verified event from "Program data:" log lines.
fn verified_event(meta: &TransactionMetadata) -> Verified {
    let events: Vec<Verified> = meta
        .logs
        .iter()
        .filter_map(|l| l.strip_prefix("Program data: "))
        .map(|b64| {
            base64::engine::general_purpose::STANDARD
                .decode(b64)
                .unwrap()
        })
        .filter(|raw| raw.starts_with(Verified::DISCRIMINATOR))
        .map(|raw| Verified::try_from_slice(&raw[Verified::DISCRIMINATOR.len()..]).unwrap())
        .collect();
    assert_eq!(events.len(), 1, "logs: {:#?}", meta.logs);
    events.into_iter().next().unwrap()
}

/// Compute units the gate itself consumed (from the runtime's log line).
fn gate_units(meta: &TransactionMetadata) -> u64 {
    let prefix = format!("Program {} consumed ", inquest_gate::ID);
    meta.logs
        .iter()
        .find_map(|l| l.strip_prefix(&prefix))
        .and_then(|rest| rest.split(' ').next())
        .and_then(|n| n.parse().ok())
        .expect("gate consumed line")
}

fn fields_for(asset_id: &str) -> Fields {
    Fields {
        asset_id: asset_id.into(),
        ..pass_fields()
    }
}

// ---------------------------------------------------------------------------
// Error code pins (doc §8)
// ---------------------------------------------------------------------------

#[test]
fn error_codes_match_contract_table() {
    use GateError::*;
    let table = [
        (AttestationMissing, 6000),
        (WrongAddress, 6001),
        (UntrustedIssuer, 6002),
        (Expired, 6003),
        (Stale, 6004),
        (AssetMismatch, 6005),
        (ChecksNotPassed, 6006),
        (Unauthorized, 6007),
        (MalformedAttestation, 6008),
        (InvalidAssetId, 6009),
        (InvalidConfig, 6010),
        (QuorumMismatch, 6011),
        (EnclaveNotRegistered, 6012),
        (EnclaveMeasurementMismatch, 6013),
        (EnclaveExpired, 6014),
        (InvalidEnclave, 6015),
    ];
    for (e, code) in table {
        assert_eq!(gate_code(e), code);
    }
}

// ---------------------------------------------------------------------------
// 1. PASS
// ---------------------------------------------------------------------------

#[test]
fn case01_valid_pass_succeeds_and_emits_verified() {
    let mut g = gate();
    let f = pass_fields();
    let a = g.publish(&f);

    let ix = g.require_verified_ix(&a, ASSET_ID);
    assert!(
        ix.accounts.iter().all(|m| !m.is_signer && !m.is_writable),
        "require_verified must take no signer and no writable account"
    );

    let before = g.env.svm.get_account(&a).unwrap();
    let meta = assert_ok(g.verify(&a, ASSET_ID));
    assert_eq!(g.env.svm.get_account(&a).unwrap(), before, "no writes");

    let ev = verified_event(&meta);
    assert_eq!(ev.asset_hash, att::asset_hash(ASSET_ID));
    assert_eq!(ev.attestation, a);
    assert_eq!(ev.tier, f.tier);
    assert_eq!(ev.checks_bitmap, f.checks_bitmap);
    assert_eq!(ev.nav_total_minor, f.nav_total_minor);
    assert_eq!(ev.nav_currency, f.nav_currency);
    assert_eq!(ev.as_of, f.as_of);
    assert_eq!(ev.expiry, EXPIRES_AT);
    assert_eq!(ev.evidence_root.to_vec(), f.evidence_root);
    assert_eq!(ev.inputs_hash.to_vec(), f.inputs_hash);

    println!(
        "require_verified compute units: gate = {}, tx total = {}",
        gate_units(&meta),
        meta.compute_units_consumed
    );
}

// ---------------------------------------------------------------------------
// 2-4. AttestationMissing
// ---------------------------------------------------------------------------

#[test]
fn case02_never_created_is_missing() {
    let mut g = gate();
    let a = att::attestation_address_for_asset(&g.env.credential, &g.env.schema, ASSET_ID);
    assert!(is_gone(&g.env.svm, &a));
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::AttestationMissing);
}

#[test]
fn case03_revoked_is_missing() {
    let mut g = gate();
    let a = g.publish(&pass_fields());
    assert_ok(g.verify(&a, ASSET_ID));
    g.revoke(&a);
    assert!(is_gone(&g.env.svm, &a));
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::AttestationMissing);
}

#[test]
fn case04_correct_bytes_wrong_owner_is_missing() {
    let mut g = gate();
    let a = g.publish(&pass_fields());
    let mut acct = g.env.svm.get_account(&a).unwrap();
    acct.owner = Pubkey::new_from_array([0x77; 32]);
    g.env.svm.set_account(a, acct).unwrap();
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::AttestationMissing);
}

#[test]
fn case04b_sas_owned_non_attestation_is_missing() {
    // The credential account is SAS-owned but has a different discriminator.
    let mut g = gate();
    let cred = g.env.credential;
    assert_gate_err(g.verify(&cred, ASSET_ID), GateError::AttestationMissing);
}

// ---------------------------------------------------------------------------
// 5. WrongAddress
// ---------------------------------------------------------------------------

#[test]
fn case05_attestation_for_other_asset_is_wrong_address() {
    let mut g = gate();
    let a_x = g.publish(&pass_fields());
    assert_gate_err(g.verify(&a_x, OTHER_ASSET_ID), GateError::WrongAddress);
    // Pass side: the right address for Y works once Y is published.
    let a_y = g.publish(&fields_for(OTHER_ASSET_ID));
    assert_ok(g.verify(&a_y, OTHER_ASSET_ID));
}

// ---------------------------------------------------------------------------
// 6. UntrustedIssuer
// ---------------------------------------------------------------------------

/// A second issuer (different authority) that also authorises the publisher.
fn second_issuer_attestation(g: &mut Gate) -> (Pubkey, Pubkey, Pubkey) {
    let rogue = Keypair::new_from_array([0xD4; 32]);
    g.env.svm.airdrop(&rogue.pubkey(), 10_000_000_000).unwrap();
    let (cred2, schema2) = create_issuer(&mut g.env.svm, &rogue, &[g.env.publisher.pubkey()]);
    let (nonce, _) = att::asset_pda(&att::asset_hash(ASSET_ID));
    let (a2, _) = att::attestation_address(&cred2, &schema2, &nonce);
    let ix = create_attestation_ix_under(
        &g.env.publisher.pubkey(),
        &cred2,
        &schema2,
        &nonce,
        &a2,
        &encode(&pass_fields()),
        EXPIRES_AT,
    );
    let p = g.env.publisher.insecure_clone();
    send(&mut g.env.svm, &[ix], &p, &[&p]).expect("SAS create under second credential");
    (cred2, schema2, a2)
}

#[test]
fn case06a_second_credential_at_its_own_address_is_wrong_address() {
    // A genuine SAS attestation under another credential lives at another
    // address, so check 2 (address) rejects it before check 3 is reached.
    let mut g = gate();
    let (_, _, a2) = second_issuer_attestation(&mut g);
    assert_gate_err(g.verify(&a2, ASSET_ID), GateError::WrongAddress);
}

#[test]
fn case06b_second_credential_bytes_at_trusted_address_is_untrusted_issuer() {
    // Defence in depth: SAS-owned bytes from the second credential placed at
    // the address the config derives (unreachable via SAS itself).
    let mut g = gate();
    let (_, _, a2) = second_issuer_attestation(&mut g);
    let foreign = g.env.svm.get_account(&a2).unwrap();
    let trusted = att::attestation_address_for_asset(&g.env.credential, &g.env.schema, ASSET_ID);
    g.env.svm.set_account(trusted, foreign).unwrap();
    assert_gate_err(g.verify(&trusted, ASSET_ID), GateError::UntrustedIssuer);
}

#[test]
fn case06c_schema_mismatch_is_untrusted_issuer() {
    let mut g = gate();
    let a = g.publish(&pass_fields());
    let mut acct = g.env.svm.get_account(&a).unwrap();
    acct.data[ATT_OFF_SCHEMA..ATT_OFF_SCHEMA + 32].copy_from_slice(&[0x55; 32]);
    g.env.svm.set_account(a, acct).unwrap();
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::UntrustedIssuer);
}

#[test]
fn case06d_unexpected_signer_is_untrusted_issuer() {
    let mut g = gate();
    let a = g.publish(&pass_fields());
    assert_ok(g.verify(&a, ASSET_ID));
    let mut p = g.default_policy();
    p.expected_signer = Pubkey::new_from_array([0x66; 32]);
    g.update_config(&p);
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::UntrustedIssuer);
}

// ---------------------------------------------------------------------------
// 7-8. Expired / Stale
// ---------------------------------------------------------------------------

#[test]
fn case07_past_expiry_is_expired() {
    let mut g = gate();
    let a = g.publish(&pass_fields());
    // Allow any age so only expiry decides.
    let mut p = g.default_policy();
    p.max_age_secs = i64::MAX;
    g.update_config(&p);

    warp_to(&mut g.env.svm, EXPIRES_AT);
    assert_ok(g.verify(&a, ASSET_ID)); // now == expiry is still valid
    warp_to(&mut g.env.svm, EXPIRES_AT + 1);
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::Expired);
}

#[test]
fn case07b_zero_expiry_is_expired() {
    // SAS treats expiry 0 as "never expires"; the gate refuses it.
    let mut g = gate();
    let a = g.publish_at(ASSET_ID, &pass_fields(), 0);
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::Expired);
}

#[test]
fn case08_old_as_of_is_stale() {
    let mut g = gate();
    let a = g.publish(&pass_fields());
    warp_to(&mut g.env.svm, AS_OF + MAX_AGE);
    assert_ok(g.verify(&a, ASSET_ID)); // exactly max_age is still fresh
    warp_to(&mut g.env.svm, AS_OF + MAX_AGE + 1);
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::Stale);
}

// ---------------------------------------------------------------------------
// 9. ChecksNotPassed
// ---------------------------------------------------------------------------

#[test]
fn case09a_review_verdict_fails_checks() {
    let mut g = gate();
    let a = g.publish(&Fields {
        overall: OVERALL_REVIEW,
        ..pass_fields()
    });
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::ChecksNotPassed);
}

#[test]
fn case09b_tier_weaker_than_max_fails_checks() {
    let mut g = gate();
    let a = g.publish(&pass_fields()); // tier 4
    let mut p = g.default_policy();
    p.max_tier = 3;
    g.update_config(&p);
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::ChecksNotPassed);

    // Pass side: tier == max_tier is accepted.
    let b = g.publish(&Fields {
        tier: 3,
        ..fields_for(OTHER_ASSET_ID)
    });
    assert_ok(g.verify(&b, OTHER_ASSET_ID));
}

#[test]
fn case09c_missing_required_bit_fails_checks() {
    let mut g = gate();
    let a = g.publish(&Fields {
        checks_bitmap: REQUIRED & !(1 << 2), // C03 missing
        ..pass_fields()
    });
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::ChecksNotPassed);

    // Pass side: extra bits beyond the required set are fine.
    let b = g.publish(&Fields {
        checks_bitmap: REQUIRED | (1 << 20),
        ..fields_for(OTHER_ASSET_ID)
    });
    assert_ok(g.verify(&b, OTHER_ASSET_ID));
}

// ---------------------------------------------------------------------------
// AssetMismatch / MalformedAttestation / InvalidAssetId
// ---------------------------------------------------------------------------

#[test]
fn asset_mismatch_data_names_other_asset() {
    let mut g = gate();
    // Publisher writes asset X's data at asset Y's nonce/address.
    let a_y = g.publish_at(OTHER_ASSET_ID, &pass_fields(), EXPIRES_AT);
    assert_gate_err(g.verify(&a_y, OTHER_ASSET_ID), GateError::AssetMismatch);
}

#[test]
fn malformed_short_evidence_root() {
    let mut g = gate();
    let a = g.publish(&Fields {
        evidence_root: vec![0xEE; 31],
        ..pass_fields()
    });
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::MalformedAttestation);
}

#[test]
fn malformed_truncated_header() {
    let mut g = gate();
    let a = g.publish(&pass_fields());
    let mut acct = g.env.svm.get_account(&a).unwrap();
    acct.data.truncate(acct.data.len() - 1);
    g.env.svm.set_account(a, acct).unwrap();
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::MalformedAttestation);
}

#[test]
fn invalid_asset_id_lowercase() {
    let mut g = gate();
    let a = g.publish(&pass_fields());
    let lower = ASSET_ID.to_lowercase();
    assert_gate_err(g.verify(&a, &lower), GateError::InvalidAssetId);
    assert_gate_err(g.verify(&a, ""), GateError::InvalidAssetId);
    assert_gate_err(g.verify(&a, &"A".repeat(65)), GateError::InvalidAssetId);
}

// ---------------------------------------------------------------------------
// Check order (doc §7): the earlier check wins when several fail.
// ---------------------------------------------------------------------------

#[test]
fn order_invalid_asset_id_before_missing() {
    let mut g = gate();
    let a = att::attestation_address_for_asset(&g.env.credential, &g.env.schema, ASSET_ID);
    assert_gate_err(g.verify(&a, "bad id"), GateError::InvalidAssetId);
}

#[test]
fn order_expired_before_checks_and_asset() {
    let mut g = gate();
    let a = g.publish_at(
        OTHER_ASSET_ID,
        &Fields {
            overall: OVERALL_REVIEW,
            ..pass_fields() // asset_id X at Y's address: AssetMismatch too
        },
        EXPIRES_AT,
    );
    warp_to(&mut g.env.svm, EXPIRES_AT + 1);
    assert_gate_err(g.verify(&a, OTHER_ASSET_ID), GateError::Expired);
    warp_to(&mut g.env.svm, AS_OF);
    assert_gate_err(g.verify(&a, OTHER_ASSET_ID), GateError::AssetMismatch);
}

// ---------------------------------------------------------------------------
// 10. Config
// ---------------------------------------------------------------------------

#[test]
fn case10a_init_config_stores_policy() {
    let g = gate();
    let c = g.config_state();
    let p = g.default_policy();
    assert_eq!(c.version, CONFIG_VERSION);
    assert_eq!(
        c.bump,
        Pubkey::find_program_address(&[CONFIG_SEED], &inquest_gate::ID).1
    );
    assert_eq!(c.admin, g.env.admin.pubkey());
    assert_eq!(c.credential, p.credential);
    assert_eq!(c.schema, p.schema);
    assert_eq!(c.expected_signer, p.expected_signer);
    assert_eq!(c.max_tier, p.max_tier);
    assert_eq!(c.required_bitmap, p.required_bitmap);
    assert_eq!(c.max_age_secs, p.max_age_secs);
    // The former 64 reserved bytes (enclave_mode, enclave_measurement,
    // reserved[15]) are all zero after init: enclave mode off.
    assert_eq!(c.enclave_mode, ENCLAVE_MODE_OFF);
    assert_eq!(c.enclave_measurement, [0u8; 48]);
    assert_eq!(c.reserved, [0u8; 15]);
    let acct = g.env.svm.get_account(&g.config).unwrap();
    assert!(acct.data[151..215].iter().all(|b| *b == 0));
    assert_eq!(acct.owner, inquest_gate::ID);
    assert_eq!(acct.data.len(), 215, "doc §6 size");
}

#[test]
fn case10b_init_config_twice_fails() {
    let mut g = gate();
    let p = g.default_policy();
    let res = g.init_config(&p);
    let f = res.as_ref().expect_err("second init must fail");
    assert!(
        f.meta.logs.iter().any(|l| l.contains("already in use")),
        "logs: {:#?}",
        f.meta.logs
    );
    // System program SystemError::AccountAlreadyInUse = 0 (via CPI from gate).
    assert_custom(res, 0);
    // Not even another key can re-init and take over admin.
    let other = Keypair::new_from_array([0xE5; 32]);
    g.env.svm.airdrop(&other.pubkey(), 1_000_000_000).unwrap();
    assert_custom(g.init_config_as(&other, &p), 0);
    assert_eq!(g.config_state().admin, g.env.admin.pubkey());
}

#[test]
fn case10c_update_by_non_admin_is_unauthorized() {
    let mut g = gate();
    let mut p = g.default_policy();
    p.expected_signer = g.caller.pubkey();
    let attacker = g.env.publisher.insecure_clone();
    assert_gate_err(g.update_config_as(&attacker, &p), GateError::Unauthorized);
    assert_eq!(g.config_state().expected_signer, g.env.publisher.pubkey());
}

#[test]
fn case10d_invalid_values_are_invalid_config() {
    let mut fresh = gate_without_config();
    let good = fresh.default_policy();
    for bad in [
        Policy {
            max_tier: 0,
            ..good
        },
        Policy {
            max_tier: 5,
            ..good
        },
        Policy {
            max_age_secs: 0,
            ..good
        },
        Policy {
            max_age_secs: -1,
            ..good
        },
    ] {
        assert_gate_err(fresh.init_config(&bad), GateError::InvalidConfig);
        let mut g = gate();
        let admin = g.env.admin.insecure_clone();
        assert_gate_err(g.update_config_as(&admin, &bad), GateError::InvalidConfig);
    }
    assert!(is_gone(&fresh.env.svm, &fresh.config));
    // Boundaries accepted.
    for ok in [1u8, 4] {
        let mut g = gate();
        g.update_config(&Policy {
            max_tier: ok,
            max_age_secs: 1,
            ..good
        });
    }
    assert_ok(fresh.init_config(&good));
}

#[test]
fn case10e_update_by_admin_takes_effect() {
    let mut g = gate();
    let a = g.publish(&pass_fields());
    assert_ok(g.verify(&a, ASSET_ID));

    let mut p = g.default_policy();
    p.required_bitmap = REQUIRED | (1 << 7); // require C08, not in the attestation
    g.update_config(&p);
    let c = g.config_state();
    assert_eq!(c.required_bitmap, p.required_bitmap);
    assert_eq!(c.admin, g.env.admin.pubkey());
    assert_eq!(c.version, CONFIG_VERSION);
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::ChecksNotPassed);

    g.update_config(&g.default_policy());
    assert_ok(g.verify(&a, ASSET_ID));
}

// ---------------------------------------------------------------------------
// 10f-10m. init_config is restricted to the program upgrade authority
// ---------------------------------------------------------------------------

fn anchor_code(e: anchor_lang::error::ErrorCode) -> u32 {
    e as u32
}

/// A funded key that is not the gate's upgrade authority.
fn attacker(g: &mut Gate) -> Keypair {
    let k = Keypair::new_from_array([0xE6; 32]);
    g.env.svm.airdrop(&k.pubkey(), 1_000_000_000).unwrap();
    k
}

#[test]
fn case10f_upgrade_authority_initialises() {
    let mut g = gate_without_config();
    assert_eq!(
        upgrade_authority(&g.env.svm, &inquest_gate::ID),
        Some(g.env.admin.pubkey())
    );
    let p = g.default_policy();
    assert_ok(g.init_config(&p));
    assert_eq!(g.config_state().admin, g.env.admin.pubkey());
}

#[test]
fn case10g_non_upgrade_authority_is_unauthorized() {
    let mut g = gate_without_config();
    let other = attacker(&mut g);
    let p = g.default_policy();
    assert_gate_err(g.init_config_as(&other, &p), GateError::Unauthorized);
    assert!(is_gone(&g.env.svm, &g.config), "no config left behind");
    // The real upgrade authority can still initialise afterwards.
    assert_ok(g.init_config(&p));
    assert_eq!(g.config_state().admin, g.env.admin.pubkey());
}

#[test]
fn case10h_program_data_of_another_program_is_unauthorized() {
    // cpi-caller as an upgradeable program whose authority is the attacker:
    // its ProgramData passes the authority check, so only the
    // program.programdata_address() == program_data link rejects it.
    let mut g = gate_without_config();
    let other = attacker(&mut g);
    let other_key = other.pubkey();
    set_upgrade_authority(&mut g.env.svm, &CPI_CALLER_ID, Some(&other_key));
    let p = g.default_policy();
    let foreign_pd = program_data_address(&CPI_CALLER_ID);
    assert_gate_err(
        g.init_config_with(&other, inquest_gate::ID, foreign_pd, &p),
        GateError::Unauthorized,
    );
    // Same mismatch with the real authority signing: still the link check.
    let admin = g.env.admin.insecure_clone();
    let admin_key = admin.pubkey();
    set_upgrade_authority(&mut g.env.svm, &CPI_CALLER_ID, Some(&admin_key));
    assert_gate_err(
        g.init_config_with(&admin, inquest_gate::ID, foreign_pd, &p),
        GateError::Unauthorized,
    );
    assert!(is_gone(&g.env.svm, &g.config));
    // Passing counterpart: the gate's own ProgramData.
    let own_pd = program_data_address(&inquest_gate::ID);
    assert_ok(g.init_config_with(&admin, inquest_gate::ID, own_pd, &p));
}

#[test]
fn case10i_final_program_cannot_be_initialised() {
    let mut g = gate_without_config();
    set_upgrade_authority(&mut g.env.svm, &inquest_gate::ID, None);
    assert_eq!(upgrade_authority(&g.env.svm, &inquest_gate::ID), None);
    let p = g.default_policy();
    assert_gate_err(g.init_config(&p), GateError::Unauthorized);
    let other = attacker(&mut g);
    assert_gate_err(g.init_config_as(&other, &p), GateError::Unauthorized);
    assert!(is_gone(&g.env.svm, &g.config));
}

#[test]
fn case10j_transferred_upgrade_authority_is_the_one_that_initialises() {
    let mut g = gate_without_config();
    let new_auth = attacker(&mut g);
    let new_key = new_auth.pubkey();
    set_upgrade_authority(&mut g.env.svm, &inquest_gate::ID, Some(&new_key));
    let p = g.default_policy();
    // The deployer key no longer qualifies ...
    assert_gate_err(g.init_config(&p), GateError::Unauthorized);
    // ... the current upgrade authority does, and becomes Config.admin.
    assert_ok(g.init_config_as(&new_auth, &p));
    assert_eq!(g.config_state().admin, new_key);
}

#[test]
fn case10k_program_account_must_be_the_gate() {
    let mut g = gate_without_config();
    let admin = g.env.admin.insecure_clone();
    let p = g.default_policy();
    let pd = program_data_address(&inquest_gate::ID);
    assert_custom(
        g.init_config_with(&admin, CPI_CALLER_ID, pd, &p),
        anchor_code(anchor_lang::error::ErrorCode::InvalidProgramId),
    );
    assert!(is_gone(&g.env.svm, &g.config));
}

#[test]
fn case10l_program_data_must_be_a_program_data_account() {
    let mut g = gate_without_config();
    let admin = g.env.admin.insecure_clone();
    let p = g.default_policy();
    // Loader-owned but the Program variant, not ProgramData.
    assert_custom(
        g.init_config_with(&admin, inquest_gate::ID, inquest_gate::ID, &p),
        anchor_code(anchor_lang::error::ErrorCode::AccountNotProgramData),
    );
    // Not owned by the upgradeable loader at all.
    let fake = g.env.admin.pubkey();
    assert_custom(
        g.init_config_with(&admin, inquest_gate::ID, fake, &p),
        anchor_code(anchor_lang::error::ErrorCode::AccountOwnedByWrongProgram),
    );
    assert!(is_gone(&g.env.svm, &g.config));
}

// ---------------------------------------------------------------------------
// 11. CPI
// ---------------------------------------------------------------------------

#[test]
fn case11a_cpi_success_propagates() {
    let mut g = gate();
    let a = g.publish(&pass_fields());
    let meta = assert_ok(g.verify_via_cpi(&a, ASSET_ID));
    assert_eq!(verified_event(&meta).attestation, a);
    println!(
        "require_verified via CPI: tx total = {}",
        meta.compute_units_consumed
    );
}

#[test]
fn case11b_cpi_revoked_propagates_attestation_missing() {
    let mut g = gate();
    let a = g.publish(&pass_fields());
    assert_ok(g.verify_via_cpi(&a, ASSET_ID));
    g.revoke(&a);
    assert_gate_err(
        g.verify_via_cpi(&a, ASSET_ID),
        GateError::AttestationMissing,
    );
}

// ---------------------------------------------------------------------------
// Pre-freeze fixes: tier range, future as_of, asset_id hyphen edges
// ---------------------------------------------------------------------------

#[test]
fn fix_tier_zero_fails_checks() {
    let mut g = gate();
    let a = g.publish(&Fields {
        tier: 0,
        ..pass_fields()
    });
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::ChecksNotPassed);

    // Pass side: tier 1 (strongest) is accepted.
    let b = g.publish(&Fields {
        tier: 1,
        ..fields_for(OTHER_ASSET_ID)
    });
    assert_ok(g.verify(&b, OTHER_ASSET_ID));
}

#[test]
fn fix_future_as_of_beyond_skew_is_stale() {
    let skew = inquest_gate::constants::MAX_FUTURE_SKEW_SECS;
    let mut g = gate(); // clock at AS_OF
    let a = g.publish(&Fields {
        as_of: AS_OF + skew + 1,
        ..pass_fields()
    });
    assert_gate_err(g.verify(&a, ASSET_ID), GateError::Stale);

    // Pass side: exactly at the skew limit is accepted.
    let b = g.publish(&Fields {
        as_of: AS_OF + skew,
        ..fields_for(OTHER_ASSET_ID)
    });
    assert_ok(g.verify(&b, OTHER_ASSET_ID));
}

#[test]
fn fix_asset_id_with_edge_hyphen_is_invalid() {
    let mut g = gate();
    let a = g.publish(&pass_fields());
    for bad in ["-INQ", "INQ-", "-", "---"] {
        assert_gate_err(g.verify(&a, bad), GateError::InvalidAssetId);
    }
}
