//! Enclave mode matrix (doc §15): register_enclave / revoke_enclave /
//! set_enclave_policy and require_verified check 3b, against the real SAS
//! binary in LiteSVM. Every failure asserts the exact error code and every
//! check also has a passing counterpart.
//!
//! Needs `anchor build` first (loads target/deploy/{inquest_gate,cpi_caller}.so).

// LiteSVM's FailedTransactionMetadata is large; fine in tests.
#![allow(clippy::result_large_err)]

mod common;

use anchor_lang::{
    prelude::{AccountMeta, Pubkey},
    solana_program::{instruction::Instruction, system_program},
    AnchorDeserialize, Discriminator, InstructionData, Space, ToAccountMetas,
};
use base64::Engine;
use common::*;
use inquest_gate::{
    attestation as att, constants::*, Config, EnclaveRecord, EnclaveRegistered, GateError,
};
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

const REQUIRED: u32 = 0b0111_1111;
const MAX_TIER: u8 = 4;
const MAX_AGE: i64 = 30 * 24 * 3600;

/// Measurement (SHA-384 / PCR0 stand-in) the policy trusts.
const MEASUREMENT: [u8; 48] = [0x4D; 48];
const OTHER_MEASUREMENT: [u8; 48] = [0x5E; 48];
const DOC_HASH: [u8; 32] = [0xD0; 32];
/// Enclave record lifetime: well inside the attestation's freshness window.
const ENCLAVE_EXPIRES_AT: i64 = AS_OF + 7 * 24 * 3600;

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/// Test-only enclave signing keys (fixed seeds). NEVER use for real wallets.
fn enclave_key() -> Keypair {
    Keypair::new_from_array([0xE1; 32])
}
fn other_enclave_key() -> Keypair {
    Keypair::new_from_array([0xE2; 32])
}

struct Gate {
    env: Env,
    caller: Keypair,
    config: Pubkey,
    enclave: Keypair,
    /// SAS credential whose only authorized signer is `enclave`.
    credential: Pubkey,
}

fn config_pda() -> Pubkey {
    Pubkey::find_program_address(&[CONFIG_SEED], &inquest_gate::ID).0
}

fn record_pda(pubkey: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[ENCLAVE_SEED, pubkey.as_ref()], &inquest_gate::ID).0
}

/// SAS + gate + cpi-caller loaded. Config is initialised (mode 0) to trust a
/// credential whose authorized signer is the enclave key, and
/// expected_signer = enclave key. No record registered, mode 0.
fn gate() -> Gate {
    let mut env = setup();
    let admin = env.admin.pubkey();
    add_upgradeable_program(&mut env.svm, &inquest_gate::ID, GATE_SO, Some(&admin));
    env.svm.add_program(CPI_CALLER_ID, CPI_CALLER_SO).unwrap();
    let caller = Keypair::new_from_array([0xC0; 32]);
    env.svm.airdrop(&caller.pubkey(), 1_000_000_000).unwrap();
    let enclave = enclave_key();
    env.svm.airdrop(&enclave.pubkey(), 1_000_000_000).unwrap();
    let issuer = Keypair::new_from_array([0xF1; 32]);
    env.svm.airdrop(&issuer.pubkey(), 1_000_000_000).unwrap();
    let (credential, schema) = create_issuer(&mut env.svm, &issuer, &[enclave.pubkey()]);

    let mut g = Gate {
        env,
        caller,
        config: config_pda(),
        enclave,
        credential,
    };
    let ix = Instruction {
        program_id: inquest_gate::ID,
        accounts: inquest_gate::accounts::InitConfig {
            admin: g.env.admin.pubkey(),
            config: g.config,
            program: inquest_gate::ID,
            program_data: program_data_address(&inquest_gate::ID),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
        data: inquest_gate::instruction::InitConfig {
            credential,
            schema,
            expected_signer: g.enclave.pubkey(),
            max_tier: MAX_TIER,
            required_bitmap: REQUIRED,
            max_age_secs: MAX_AGE,
        }
        .data(),
    };
    let a = g.admin();
    assert_ok(send_meta(&mut g.env.svm, &[ix], &a, &[&a]));
    g
}

/// gate() + enclave registered with MEASUREMENT + mode 1 with MEASUREMENT.
fn enclave_gate() -> Gate {
    let mut g = gate();
    let k = g.enclave.pubkey();
    assert_ok(g.register(&k, PLATFORM_AWS_NITRO, MEASUREMENT, ENCLAVE_EXPIRES_AT));
    assert_ok(g.set_policy(ENCLAVE_MODE_RECORD, MEASUREMENT));
    g
}

impl Gate {
    fn admin(&self) -> Keypair {
        self.env.admin.insecure_clone()
    }

    fn config_state(&self) -> Config {
        let acct = self.env.svm.get_account(&self.config).expect("config");
        assert_eq!(&acct.data[..8], Config::DISCRIMINATOR);
        Config::deserialize(&mut &acct.data[8..]).unwrap()
    }

    fn record_state(&self, pubkey: &Pubkey) -> EnclaveRecord {
        let acct = self
            .env
            .svm
            .get_account(&record_pda(pubkey))
            .expect("record");
        assert_eq!(acct.owner, inquest_gate::ID);
        assert_eq!(&acct.data[..8], EnclaveRecord::DISCRIMINATOR);
        EnclaveRecord::deserialize(&mut &acct.data[8..]).unwrap()
    }

    fn register_as(
        &mut self,
        admin: &Keypair,
        pubkey: &Pubkey,
        platform: u8,
        measurement: [u8; 48],
        expires_at: i64,
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let ix = Instruction {
            program_id: inquest_gate::ID,
            accounts: inquest_gate::accounts::RegisterEnclave {
                admin: admin.pubkey(),
                config: self.config,
                enclave: record_pda(pubkey),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: inquest_gate::instruction::RegisterEnclave {
                pubkey: *pubkey,
                platform,
                measurement,
                doc_hash: DOC_HASH,
                expires_at,
            }
            .data(),
        };
        send_meta(&mut self.env.svm, &[ix], admin, &[admin])
    }

    fn register(
        &mut self,
        pubkey: &Pubkey,
        platform: u8,
        measurement: [u8; 48],
        expires_at: i64,
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let a = self.admin();
        self.register_as(&a, pubkey, platform, measurement, expires_at)
    }

    fn revoke_as(
        &mut self,
        admin: &Keypair,
        pubkey: &Pubkey,
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let ix = Instruction {
            program_id: inquest_gate::ID,
            accounts: inquest_gate::accounts::RevokeEnclave {
                admin: admin.pubkey(),
                config: self.config,
                enclave: record_pda(pubkey),
            }
            .to_account_metas(None),
            data: inquest_gate::instruction::RevokeEnclave { pubkey: *pubkey }.data(),
        };
        send_meta(&mut self.env.svm, &[ix], admin, &[admin])
    }

    fn set_policy_as(
        &mut self,
        admin: &Keypair,
        mode: u8,
        measurement: [u8; 48],
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let ix = Instruction {
            program_id: inquest_gate::ID,
            accounts: inquest_gate::accounts::SetEnclavePolicy {
                admin: admin.pubkey(),
                config: self.config,
            }
            .to_account_metas(None),
            data: inquest_gate::instruction::SetEnclavePolicy { mode, measurement }.data(),
        };
        send_meta(&mut self.env.svm, &[ix], admin, &[admin])
    }

    fn set_policy(
        &mut self,
        mode: u8,
        measurement: [u8; 48],
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let a = self.admin();
        self.set_policy_as(&a, mode, measurement)
    }

    /// SAS attestation for ASSET_ID signed by the enclave key.
    fn publish(&mut self) -> Pubkey {
        self.publish_by(&self.enclave.insecure_clone(), &self.credential.clone())
    }

    fn publish_by(&mut self, signer: &Keypair, credential: &Pubkey) -> Pubkey {
        let schema = att::schema_address(credential).0;
        let (nonce, _) = att::asset_pda(&att::asset_hash(ASSET_ID));
        let (attestation, _) = att::attestation_address(credential, &schema, &nonce);
        let ix = create_attestation_ix_under(
            &signer.pubkey(),
            credential,
            &schema,
            &nonce,
            &attestation,
            &encode(&pass_fields()),
            EXPIRES_AT,
        );
        send(&mut self.env.svm, &[ix], signer, &[signer]).expect("SAS create");
        attestation
    }

    fn verify_with(
        &mut self,
        attestation: &Pubkey,
        remaining: &[Pubkey],
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let mut accounts = inquest_gate::accounts::RequireVerified {
            config: self.config,
            attestation: *attestation,
        }
        .to_account_metas(None);
        accounts.extend(
            remaining
                .iter()
                .map(|k| AccountMeta::new_readonly(*k, false)),
        );
        let ix = Instruction {
            program_id: inquest_gate::ID,
            accounts,
            data: inquest_gate::instruction::RequireVerified {
                asset_id: ASSET_ID.into(),
            }
            .data(),
        };
        let c = self.caller.insecure_clone();
        send_meta(&mut self.env.svm, &[ix], &c, &[&c])
    }

    /// require_verified with the enclave key's record as remaining_accounts[0].
    fn verify(
        &mut self,
        attestation: &Pubkey,
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let r = record_pda(&self.enclave.pubkey());
        self.verify_with(attestation, &[r])
    }

    fn verify_via_cpi(
        &mut self,
        attestation: &Pubkey,
        remaining: &[Pubkey],
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let mut data =
            solana_sha256_hasher::hashv(&[b"global:verify_via_gate"]).to_bytes()[..8].to_vec();
        data.extend_from_slice(&(ASSET_ID.len() as u32).to_le_bytes());
        data.extend_from_slice(ASSET_ID.as_bytes());
        let mut accounts = vec![
            AccountMeta::new_readonly(self.config, false),
            AccountMeta::new_readonly(*attestation, false),
            AccountMeta::new_readonly(inquest_gate::ID, false),
        ];
        accounts.extend(
            remaining
                .iter()
                .map(|k| AccountMeta::new_readonly(*k, false)),
        );
        let ix = Instruction {
            program_id: CPI_CALLER_ID,
            accounts,
            data,
        };
        let c = self.caller.insecure_clone();
        send_meta(&mut self.env.svm, &[ix], &c, &[&c])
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

fn events<T: AnchorDeserialize + Discriminator>(meta: &TransactionMetadata) -> Vec<T> {
    meta.logs
        .iter()
        .filter_map(|l| l.strip_prefix("Program data: "))
        .map(|b64| {
            base64::engine::general_purpose::STANDARD
                .decode(b64)
                .unwrap()
        })
        .filter(|raw| raw.starts_with(T::DISCRIMINATOR))
        .map(|raw| T::try_from_slice(&raw[T::DISCRIMINATOR.len()..]).unwrap())
        .collect()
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

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

#[test]
fn config_stays_215_bytes_with_enclave_fields_at_doc_offsets() {
    let mut g = gate();
    assert_eq!(8 + Config::INIT_SPACE, 215, "doc §6 size");
    let acct = g.env.svm.get_account(&g.config).unwrap();
    assert_eq!(acct.data.len(), 215);
    assert!(acct.data[151..215].iter().all(|b| *b == 0), "init: mode 0");
    let c = g.config_state();
    assert_eq!(c.enclave_mode, ENCLAVE_MODE_OFF);
    assert_eq!(c.enclave_measurement, [0u8; 48]);

    assert_ok(g.set_policy(ENCLAVE_MODE_RECORD, MEASUREMENT));
    let acct = g.env.svm.get_account(&g.config).unwrap();
    assert_eq!(acct.data.len(), 215);
    assert_eq!(acct.data[151], ENCLAVE_MODE_RECORD, "enclave_mode @151");
    assert_eq!(&acct.data[152..200], &MEASUREMENT, "measurement @152..200");
    assert!(acct.data[200..215].iter().all(|b| *b == 0), "reserved[15]");
}

#[test]
fn enclave_record_layout_and_register_event() {
    let mut g = gate();
    let k = g.enclave.pubkey();
    let meta = assert_ok(g.register(&k, PLATFORM_AMD_SEV_SNP, MEASUREMENT, ENCLAVE_EXPIRES_AT));
    assert_eq!(8 + EnclaveRecord::INIT_SPACE, 139, "doc §15 size");
    let acct = g.env.svm.get_account(&record_pda(&k)).unwrap();
    assert_eq!(acct.data.len(), 139);

    let r = g.record_state(&k);
    assert_eq!(r.version, ENCLAVE_RECORD_VERSION);
    assert_eq!(
        r.bump,
        Pubkey::find_program_address(&[ENCLAVE_SEED, k.as_ref()], &inquest_gate::ID).1
    );
    assert_eq!(r.pubkey, k);
    assert_eq!(r.platform, PLATFORM_AMD_SEV_SNP);
    assert_eq!(r.measurement, MEASUREMENT);
    assert_eq!(r.doc_hash, DOC_HASH);
    assert_eq!(r.registered_at, AS_OF);
    assert_eq!(r.expires_at, ENCLAVE_EXPIRES_AT);

    let evs = events::<EnclaveRegistered>(&meta);
    assert_eq!(evs.len(), 1);
    let ev = &evs[0];
    assert_eq!(ev.pubkey, k);
    assert_eq!(ev.platform, PLATFORM_AMD_SEV_SNP);
    assert_eq!(ev.measurement, MEASUREMENT);
    assert_eq!(ev.doc_hash, DOC_HASH);
    assert_eq!(ev.expires_at, ENCLAVE_EXPIRES_AT);
}

// ---------------------------------------------------------------------------
// Mode 0: unchanged behaviour
// ---------------------------------------------------------------------------

#[test]
fn mode0_verifies_with_and_without_remaining_accounts() {
    let mut g = gate();
    let a = g.publish();
    let m0 = assert_ok(g.verify_with(&a, &[]));
    // Extra accounts of any kind are ignored: junk, an unregistered PDA,
    // and (after registering) a real record.
    let junk = Pubkey::new_from_array([0x99; 32]);
    assert_ok(g.verify_with(&a, &[junk]));
    assert_ok(g.verify(&a));
    let k = g.enclave.pubkey();
    assert_ok(g.register(&k, PLATFORM_AWS_NITRO, MEASUREMENT, ENCLAVE_EXPIRES_AT));
    assert_ok(g.verify(&a));
    assert_ok(g.verify_with(&a, &[junk, record_pda(&k)]));
    // Mode 0 with a stored measurement still ignores records.
    assert_ok(g.set_policy(ENCLAVE_MODE_OFF, OTHER_MEASUREMENT));
    assert_ok(g.verify_with(&a, &[]));
    println!("require_verified mode 0: gate = {} CU", gate_units(&m0));
}

// ---------------------------------------------------------------------------
// Mode 1: PASS
// ---------------------------------------------------------------------------

#[test]
fn mode1_registered_enclave_signer_verifies() {
    let mut g = enclave_gate();
    let a = g.publish();
    let m1 = assert_ok(g.verify(&a));
    assert_eq!(events::<inquest_gate::Verified>(&m1).len(), 1);

    // Same attestation in mode 0 for a like-for-like CU comparison.
    assert_ok(g.set_policy(ENCLAVE_MODE_OFF, [0u8; 48]));
    let m0 = assert_ok(g.verify_with(&a, &[]));
    println!(
        "require_verified compute units: mode 0 gate = {} (tx {}), mode 1 gate = {} (tx {})",
        gate_units(&m0),
        m0.compute_units_consumed,
        gate_units(&m1),
        m1.compute_units_consumed
    );
}

#[test]
fn mode_off_again_needs_no_record() {
    let mut g = enclave_gate();
    let a = g.publish();
    assert_gate_err(g.verify_with(&a, &[]), GateError::EnclaveNotRegistered);
    assert_ok(g.set_policy(ENCLAVE_MODE_OFF, [0u8; 48]));
    assert_ok(g.verify_with(&a, &[]));
}

// ---------------------------------------------------------------------------
// Check 3b: EnclaveNotRegistered
// ---------------------------------------------------------------------------

#[test]
fn mode1_without_remaining_account_is_not_registered() {
    let mut g = enclave_gate();
    let a = g.publish();
    assert_gate_err(g.verify_with(&a, &[]), GateError::EnclaveNotRegistered);
    assert_ok(g.verify(&a));
}

#[test]
fn mode1_unregistered_pda_is_not_registered() {
    let mut g = gate();
    assert_ok(g.set_policy(ENCLAVE_MODE_RECORD, MEASUREMENT));
    let a = g.publish();
    // Right PDA, never created.
    assert_gate_err(g.verify(&a), GateError::EnclaveNotRegistered);
    let k = g.enclave.pubkey();
    assert_ok(g.register(&k, PLATFORM_AWS_NITRO, MEASUREMENT, ENCLAVE_EXPIRES_AT));
    assert_ok(g.verify(&a));
}

#[test]
fn mode1_record_for_other_key_is_not_registered() {
    let mut g = enclave_gate();
    let other = other_enclave_key().pubkey();
    assert_ok(g.register(&other, PLATFORM_AWS_NITRO, MEASUREMENT, ENCLAVE_EXPIRES_AT));
    let a = g.publish();
    assert_gate_err(
        g.verify_with(&a, &[record_pda(&other)]),
        GateError::EnclaveNotRegistered,
    );
    // Order matters: only remaining_accounts[0] is read.
    assert_gate_err(
        g.verify_with(&a, &[record_pda(&other), record_pda(&g.enclave.pubkey())]),
        GateError::EnclaveNotRegistered,
    );
    assert_ok(g.verify(&a));
}

#[test]
fn mode1_record_bytes_owned_by_other_program_is_not_registered() {
    let mut g = enclave_gate();
    let a = g.publish();
    let r = record_pda(&g.enclave.pubkey());
    let real = g.env.svm.get_account(&r).unwrap();
    assert_ok(g.verify(&a));

    let mut fake = real.clone();
    fake.owner = Pubkey::new_from_array([0x77; 32]);
    g.env.svm.set_account(r, fake).unwrap();
    assert_gate_err(g.verify(&a), GateError::EnclaveNotRegistered);

    g.env.svm.set_account(r, real).unwrap();
    assert_ok(g.verify(&a));
}

#[test]
fn mode1_gate_owned_wrong_discriminator_is_not_registered() {
    let mut g = enclave_gate();
    let a = g.publish();
    let r = record_pda(&g.enclave.pubkey());
    let real = g.env.svm.get_account(&r).unwrap();

    let mut bad = real.clone();
    bad.data[..8].copy_from_slice(Config::DISCRIMINATOR);
    g.env.svm.set_account(r, bad).unwrap();
    assert_gate_err(g.verify(&a), GateError::EnclaveNotRegistered);

    // The config account itself (gate-owned, other type) is rejected too.
    let cfg = g.config;
    assert_gate_err(g.verify_with(&a, &[cfg]), GateError::EnclaveNotRegistered);

    g.env.svm.set_account(r, real).unwrap();
    assert_ok(g.verify(&a));
}

#[test]
fn mode1_valid_record_copied_to_other_address_is_not_registered() {
    let mut g = enclave_gate();
    let a = g.publish();
    let real = g
        .env
        .svm
        .get_account(&record_pda(&g.enclave.pubkey()))
        .unwrap();
    let elsewhere = Pubkey::new_from_array([0x55; 32]);
    g.env.svm.set_account(elsewhere, real).unwrap();
    assert_gate_err(
        g.verify_with(&a, &[elsewhere]),
        GateError::EnclaveNotRegistered,
    );
    assert_ok(g.verify(&a));
}

#[test]
fn mode1_revoked_record_is_not_registered() {
    let mut g = enclave_gate();
    let a = g.publish();
    assert_ok(g.verify(&a));
    let k = g.enclave.pubkey();
    let r = record_pda(&k);
    let rent = g.env.svm.get_account(&r).unwrap().lamports;
    let admin_before = g.env.svm.get_balance(&g.env.admin.pubkey()).unwrap();

    let meta = assert_ok(g.revoke_as(&g.admin(), &k));
    assert!(is_gone(&g.env.svm, &r));
    let admin_after = g.env.svm.get_balance(&g.env.admin.pubkey()).unwrap();
    assert_eq!(admin_after, admin_before + rent - meta.fee, "rent to admin");
    assert_gate_err(g.verify(&a), GateError::EnclaveNotRegistered);

    // Re-registration restores it.
    assert_ok(g.register(&k, PLATFORM_AWS_NITRO, MEASUREMENT, ENCLAVE_EXPIRES_AT));
    assert_ok(g.verify(&a));
}

// ---------------------------------------------------------------------------
// Check 3b: EnclaveMeasurementMismatch, EnclaveExpired
// ---------------------------------------------------------------------------

#[test]
fn mode1_measurement_mismatch_then_policy_update_passes() {
    let mut g = gate();
    let k = g.enclave.pubkey();
    assert_ok(g.register(
        &k,
        PLATFORM_AWS_NITRO,
        OTHER_MEASUREMENT,
        ENCLAVE_EXPIRES_AT,
    ));
    assert_ok(g.set_policy(ENCLAVE_MODE_RECORD, MEASUREMENT));
    let a = g.publish();
    assert_gate_err(g.verify(&a), GateError::EnclaveMeasurementMismatch);

    assert_ok(g.set_policy(ENCLAVE_MODE_RECORD, OTHER_MEASUREMENT));
    assert_eq!(g.config_state().enclave_measurement, OTHER_MEASUREMENT);
    assert_ok(g.verify(&a));
}

#[test]
fn mode1_record_expiry_boundary() {
    let mut g = enclave_gate();
    let a = g.publish();
    warp_to(&mut g.env.svm, ENCLAVE_EXPIRES_AT - 1);
    assert_ok(g.verify(&a));
    warp_to(&mut g.env.svm, ENCLAVE_EXPIRES_AT);
    assert_gate_err(g.verify(&a), GateError::EnclaveExpired);
    warp_to(&mut g.env.svm, ENCLAVE_EXPIRES_AT + 1);
    assert_gate_err(g.verify(&a), GateError::EnclaveExpired);
}

// ---------------------------------------------------------------------------
// Check order: 3 before 3b, 3b before 4/5
// ---------------------------------------------------------------------------

#[test]
fn order_untrusted_signer_before_enclave_check() {
    let mut g = enclave_gate();
    // Attestation by the publisher under the setup() credential: trust the
    // credential but keep expected_signer = enclave key -> UntrustedIssuer
    // wins over the (also missing) enclave record.
    let publisher = g.env.publisher.insecure_clone();
    let cred = g.env.credential;
    let a = g.publish_by(&publisher, &cred);
    let ix = Instruction {
        program_id: inquest_gate::ID,
        accounts: inquest_gate::accounts::UpdateConfig {
            admin: g.env.admin.pubkey(),
            config: g.config,
        }
        .to_account_metas(None),
        data: inquest_gate::instruction::UpdateConfig {
            credential: cred,
            schema: g.env.schema,
            expected_signer: g.enclave.pubkey(),
            max_tier: MAX_TIER,
            required_bitmap: REQUIRED,
            max_age_secs: MAX_AGE,
        }
        .data(),
    };
    let admin = g.admin();
    assert_ok(send_meta(&mut g.env.svm, &[ix], &admin, &[&admin]));
    assert_gate_err(g.verify_with(&a, &[]), GateError::UntrustedIssuer);
}

#[test]
fn order_enclave_check_before_expiry() {
    let mut g = enclave_gate();
    let a = g.publish();
    // Attestation expired AND enclave record expired AND none passed.
    warp_to(&mut g.env.svm, EXPIRES_AT + 1);
    assert_gate_err(g.verify_with(&a, &[]), GateError::EnclaveNotRegistered);
    assert_gate_err(g.verify(&a), GateError::EnclaveExpired);
    // Fresh record: now the attestation's own expiry is what fails.
    let k = g.enclave.pubkey();
    assert_ok(g.revoke_as(&g.admin(), &k));
    assert_ok(g.register(&k, PLATFORM_AWS_NITRO, MEASUREMENT, EXPIRES_AT + 100));
    assert_gate_err(g.verify(&a), GateError::Expired);
}

// ---------------------------------------------------------------------------
// Admin instructions: Unauthorized, InvalidEnclave, double register
// ---------------------------------------------------------------------------

#[test]
fn non_admin_is_unauthorized_for_all_enclave_instructions() {
    let mut g = gate();
    let attacker = g.env.publisher.insecure_clone();
    let k = g.enclave.pubkey();

    assert_gate_err(
        g.register_as(
            &attacker,
            &k,
            PLATFORM_AWS_NITRO,
            MEASUREMENT,
            ENCLAVE_EXPIRES_AT,
        ),
        GateError::Unauthorized,
    );
    assert!(is_gone(&g.env.svm, &record_pda(&k)));
    assert_ok(g.register(&k, PLATFORM_AWS_NITRO, MEASUREMENT, ENCLAVE_EXPIRES_AT));

    assert_gate_err(
        g.set_policy_as(&attacker, ENCLAVE_MODE_RECORD, MEASUREMENT),
        GateError::Unauthorized,
    );
    assert_eq!(g.config_state().enclave_mode, ENCLAVE_MODE_OFF);
    assert_ok(g.set_policy(ENCLAVE_MODE_RECORD, MEASUREMENT));
    assert_eq!(g.config_state().enclave_mode, ENCLAVE_MODE_RECORD);

    assert_gate_err(g.revoke_as(&attacker, &k), GateError::Unauthorized);
    assert!(!is_gone(&g.env.svm, &record_pda(&k)));
    assert_ok(g.revoke_as(&g.admin(), &k));
    assert!(is_gone(&g.env.svm, &record_pda(&k)));
}

#[test]
fn register_validates_platform_measurement_and_expiry() {
    let mut g = gate();
    let k = g.enclave.pubkey();
    for bad_platform in [0u8, 4, 6, 255] {
        assert_gate_err(
            g.register(&k, bad_platform, MEASUREMENT, ENCLAVE_EXPIRES_AT),
            GateError::InvalidEnclave,
        );
    }
    assert_gate_err(
        g.register(&k, PLATFORM_AWS_NITRO, [0u8; 48], ENCLAVE_EXPIRES_AT),
        GateError::InvalidEnclave,
    );
    for bad_expiry in [AS_OF, AS_OF - 1, 0] {
        assert_gate_err(
            g.register(&k, PLATFORM_AWS_NITRO, MEASUREMENT, bad_expiry),
            GateError::InvalidEnclave,
        );
    }
    assert!(is_gone(&g.env.svm, &record_pda(&k)));

    // Pass side: every SCC platform tag, a one-byte measurement, now + 1.
    let mut one_byte = [0u8; 48];
    one_byte[47] = 1;
    for (i, platform) in [
        PLATFORM_AMD_SEV_SNP,
        PLATFORM_AWS_NITRO,
        PLATFORM_GCP,
        PLATFORM_INTEL_TDX,
    ]
    .into_iter()
    .enumerate()
    {
        let key = Keypair::new_from_array([0x30 + i as u8; 32]).pubkey();
        assert_ok(g.register(&key, platform, one_byte, AS_OF + 1));
        assert_eq!(g.record_state(&key).platform, platform);
    }
}

#[test]
fn set_policy_validates_mode_and_measurement() {
    let mut g = gate();
    for bad_mode in [ENCLAVE_MODE_SCC, 3, 255] {
        assert_gate_err(
            g.set_policy(bad_mode, MEASUREMENT),
            GateError::InvalidEnclave,
        );
    }
    assert_gate_err(
        g.set_policy(ENCLAVE_MODE_RECORD, [0u8; 48]),
        GateError::InvalidEnclave,
    );
    assert_eq!(g.config_state().enclave_mode, ENCLAVE_MODE_OFF);

    assert_ok(g.set_policy(ENCLAVE_MODE_OFF, [0u8; 48]));
    assert_ok(g.set_policy(ENCLAVE_MODE_RECORD, MEASUREMENT));
    let c = g.config_state();
    assert_eq!(c.enclave_mode, ENCLAVE_MODE_RECORD);
    assert_eq!(c.enclave_measurement, MEASUREMENT);
    // Other policy fields untouched.
    assert_eq!(c.expected_signer, g.enclave.pubkey());
    assert_eq!(c.max_age_secs, MAX_AGE);
}

#[test]
fn double_register_is_already_in_use() {
    let mut g = gate();
    let k = g.enclave.pubkey();
    assert_ok(g.register(&k, PLATFORM_AWS_NITRO, MEASUREMENT, ENCLAVE_EXPIRES_AT));
    let res = g.register(&k, PLATFORM_GCP, OTHER_MEASUREMENT, ENCLAVE_EXPIRES_AT + 1);
    let f = res.as_ref().expect_err("second register must fail");
    assert!(
        f.meta.logs.iter().any(|l| l.contains("already in use")),
        "logs: {:#?}",
        f.meta.logs
    );
    assert_custom(res, 0);
    // Original record unchanged.
    let r = g.record_state(&k);
    assert_eq!(r.platform, PLATFORM_AWS_NITRO);
    assert_eq!(r.measurement, MEASUREMENT);
}

// ---------------------------------------------------------------------------
// CPI
// ---------------------------------------------------------------------------

#[test]
fn mode1_cpi_forwards_record() {
    let mut g = enclave_gate();
    let a = g.publish();
    let r = record_pda(&g.enclave.pubkey());
    let meta = assert_ok(g.verify_via_cpi(&a, &[r]));
    assert_eq!(events::<inquest_gate::Verified>(&meta).len(), 1);
    assert_gate_err(g.verify_via_cpi(&a, &[]), GateError::EnclaveNotRegistered);
    let k = g.enclave.pubkey();
    assert_ok(g.revoke_as(&g.admin(), &k));
    assert_gate_err(g.verify_via_cpi(&a, &[r]), GateError::EnclaveNotRegistered);
    println!(
        "require_verified via CPI, mode 1: tx total = {}",
        meta.compute_units_consumed
    );
}
