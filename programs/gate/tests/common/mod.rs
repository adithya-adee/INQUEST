//! Test helpers: SAS instruction builders (hand-encoded from the SAS source),
//! a reference encoder for schema "inquest-asset" v1, and fixed test keys.
#![allow(dead_code, clippy::result_large_err)]

use anchor_lang::{
    prelude::{Clock, Pubkey},
    solana_program::{
        bpf_loader_upgradeable,
        instruction::{AccountMeta, Instruction},
        system_program,
    },
};
use inquest_gate::{attestation as att, constants::*};
use litesvm::LiteSVM;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

// SAS instruction tags (AttestationServiceInstruction, repr(u8)).
const IX_CREATE_CREDENTIAL: u8 = 0;
const IX_CREATE_SCHEMA: u8 = 1;
const IX_CREATE_ATTESTATION: u8 = 6;
const IX_CLOSE_ATTESTATION: u8 = 7;

pub const AS_OF: i64 = 1_795_824_000; // 2026-11-28 00:00 UTC
pub const EXPIRES_AT: i64 = 1_803_600_000; // as_of + 90 days
pub const ASSET_ID: &str = "INQ-IN-2026-0001";

/// Test-only keys from fixed seeds so fixture addresses are reproducible.
/// NEVER use these seeds for real wallets.
pub fn admin() -> Keypair {
    Keypair::new_from_array([0xA1; 32])
}
pub fn publisher() -> Keypair {
    Keypair::new_from_array([0xB2; 32])
}

/// Fields of one attestation, in schema order.
#[derive(Clone, Debug)]
pub struct Fields {
    pub overall: u8,
    pub tier: u8,
    pub checks_bitmap: u32,
    pub nav_total_minor: u64,
    pub as_of: i64,
    pub evidence_root: Vec<u8>,
    pub inputs_hash: Vec<u8>,
    pub asset_id: String,
    pub code_hash: String,
    pub nav_currency: String,
    pub method_version: String,
}

/// The canonical PASS fixture (plan example: clean pack, all C01-C07 verified).
pub fn pass_fields() -> Fields {
    Fields {
        overall: OVERALL_PASS,
        tier: 4, // weakest required check: C01 is T4
        checks_bitmap: 0b0111_1111,
        nav_total_minor: 1_250_000_000,
        as_of: AS_OF,
        evidence_root: (0x00..0x20).collect(),
        inputs_hash: (0x20..0x40).collect(),
        asset_id: ASSET_ID.into(),
        code_hash: "5e2b9c0d4a1f8e7b6c3d2a1908f7e6d5c4b3a291".into(),
        nav_currency: "INR".into(),
        method_version: "nav-v0.1".into(),
    }
}

fn push_vec(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(bytes);
}

/// Reference encoder: fields -> attestation `data` bytes (little-endian,
/// u32 length prefixes, schema order). The TS encoder must match this.
pub fn encode(f: &Fields) -> Vec<u8> {
    let mut d = Vec::new();
    d.push(f.overall);
    d.push(f.tier);
    d.extend_from_slice(&f.checks_bitmap.to_le_bytes());
    d.extend_from_slice(&f.nav_total_minor.to_le_bytes());
    d.extend_from_slice(&f.as_of.to_le_bytes());
    push_vec(&mut d, &f.evidence_root);
    push_vec(&mut d, &f.inputs_hash);
    push_vec(&mut d, f.asset_id.as_bytes());
    push_vec(&mut d, f.code_hash.as_bytes());
    push_vec(&mut d, f.nav_currency.as_bytes());
    push_vec(&mut d, f.method_version.as_bytes());
    d
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub struct Env {
    pub svm: LiteSVM,
    pub admin: Keypair,
    pub publisher: Keypair,
    pub credential: Pubkey,
    pub schema: Pubkey,
}

/// LiteSVM with the devnet SAS binary loaded, clock at AS_OF, and the
/// INQUEST credential + schema created exactly as setup-sas.ts will.
pub fn setup() -> Env {
    let mut svm = LiteSVM::new();
    svm.add_program(SAS_PROGRAM_ID, include_bytes!("../fixtures/sas.so"))
        .unwrap();
    let mut clock = svm.get_sysvar::<Clock>();
    clock.unix_timestamp = AS_OF;
    svm.set_sysvar::<Clock>(&clock);

    let admin = admin();
    let publisher = publisher();
    svm.airdrop(&admin.pubkey(), 10_000_000_000).unwrap();
    svm.airdrop(&publisher.pubkey(), 10_000_000_000).unwrap();

    let (credential, _) = att::credential_address(&admin.pubkey());
    let (schema, _) = att::schema_address(&credential);

    let ix = create_credential_ix(&admin.pubkey(), &credential, &[publisher.pubkey()]);
    send(&mut svm, &[ix], &admin, &[&admin]).expect("create credential");
    let ix = create_schema_ix(&admin.pubkey(), &credential, &schema);
    send(&mut svm, &[ix], &admin, &[&admin]).expect("create schema");

    Env {
        svm,
        admin,
        publisher,
        credential,
        schema,
    }
}

pub fn send(
    svm: &mut LiteSVM,
    ixs: &[Instruction],
    payer: &Keypair,
    signers: &[&Keypair],
) -> Result<(), String> {
    let msg = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &svm.latest_blockhash());
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
    let res = svm
        .send_transaction(tx)
        .map(|_| ())
        .map_err(|e| format!("{:?}", e.err));
    svm.expire_blockhash();
    res
}

pub fn create_credential_ix(
    authority: &Pubkey,
    credential: &Pubkey,
    signers: &[Pubkey],
) -> Instruction {
    let mut data = vec![IX_CREATE_CREDENTIAL];
    push_vec(&mut data, CREDENTIAL_NAME);
    data.extend_from_slice(&(signers.len() as u32).to_le_bytes());
    for s in signers {
        data.extend_from_slice(s.as_ref());
    }
    Instruction {
        program_id: SAS_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(*authority, true), // payer
            AccountMeta::new(*credential, false),
            AccountMeta::new_readonly(*authority, true),
            AccountMeta::new_readonly(system_program::ID, false),
        ],
        data,
    }
}

pub fn create_schema_ix(authority: &Pubkey, credential: &Pubkey, schema: &Pubkey) -> Instruction {
    let mut data = vec![IX_CREATE_SCHEMA];
    push_vec(&mut data, SCHEMA_NAME);
    push_vec(&mut data, SCHEMA_DESCRIPTION);
    push_vec(&mut data, &SCHEMA_LAYOUT);
    data.extend_from_slice(&(SCHEMA_FIELD_NAMES.len() as u32).to_le_bytes());
    for name in SCHEMA_FIELD_NAMES {
        push_vec(&mut data, name.as_bytes());
    }
    Instruction {
        program_id: SAS_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(*authority, true), // payer
            AccountMeta::new_readonly(*authority, true),
            AccountMeta::new_readonly(*credential, false),
            AccountMeta::new(*schema, false),
            AccountMeta::new_readonly(system_program::ID, false),
        ],
        data,
    }
}

pub fn create_attestation_ix(
    env: &Env,
    nonce: &Pubkey,
    attestation: &Pubkey,
    data_bytes: &[u8],
    expiry: i64,
) -> Instruction {
    create_attestation_ix_under(
        &env.publisher.pubkey(),
        &env.credential,
        &env.schema,
        nonce,
        attestation,
        data_bytes,
        expiry,
    )
}

/// CreateAttestation under an explicit credential + schema; `signer` pays.
pub fn create_attestation_ix_under(
    signer: &Pubkey,
    credential: &Pubkey,
    schema: &Pubkey,
    nonce: &Pubkey,
    attestation: &Pubkey,
    data_bytes: &[u8],
    expiry: i64,
) -> Instruction {
    let mut data = vec![IX_CREATE_ATTESTATION];
    data.extend_from_slice(nonce.as_ref());
    push_vec(&mut data, data_bytes);
    data.extend_from_slice(&expiry.to_le_bytes());
    let p = *signer;
    Instruction {
        program_id: SAS_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(p, true),          // payer
            AccountMeta::new_readonly(p, true), // authorized signer
            AccountMeta::new_readonly(*credential, false),
            AccountMeta::new_readonly(*schema, false),
            AccountMeta::new(*attestation, false),
            AccountMeta::new_readonly(system_program::ID, false),
        ],
        data,
    }
}

pub fn close_attestation_ix(env: &Env, attestation: &Pubkey) -> Instruction {
    let p = env.publisher.pubkey();
    Instruction {
        program_id: SAS_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(p, true),          // payer (receives rent)
            AccountMeta::new_readonly(p, true), // authorized signer
            AccountMeta::new_readonly(env.credential, false),
            AccountMeta::new(*attestation, false),
            AccountMeta::new_readonly(SAS_EVENT_AUTHORITY, false),
            AccountMeta::new_readonly(system_program::ID, false),
            AccountMeta::new_readonly(SAS_PROGRAM_ID, false),
        ],
        data: vec![IX_CLOSE_ATTESTATION],
    }
}

/// True when the account does not exist (closed or never created).
pub fn is_gone(svm: &LiteSVM, key: &Pubkey) -> bool {
    match svm.get_account(key) {
        None => true,
        Some(a) => a.lamports == 0 && a.data.is_empty(),
    }
}

/// Like `send`, but returns LiteSVM's full metadata (logs, compute units)
/// on success and the typed error + logs on failure.
pub fn send_meta(
    svm: &mut LiteSVM,
    ixs: &[Instruction],
    payer: &Keypair,
    signers: &[&Keypair],
) -> Result<litesvm::types::TransactionMetadata, litesvm::types::FailedTransactionMetadata> {
    let msg = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &svm.latest_blockhash());
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
    let res = svm.send_transaction(tx);
    svm.expire_blockhash();
    res
}

/// Set the LiteSVM clock's unix_timestamp.
pub fn warp_to(svm: &mut LiteSVM, unix_timestamp: i64) {
    let mut clock = svm.get_sysvar::<Clock>();
    clock.unix_timestamp = unix_timestamp;
    svm.set_sysvar::<Clock>(&clock);
}

/// Create a credential + schema for `authority` exactly as `setup` does for
/// admin; returns (credential, schema).
pub fn create_issuer(
    svm: &mut LiteSVM,
    authority: &Keypair,
    signers: &[Pubkey],
) -> (Pubkey, Pubkey) {
    let (credential, _) = att::credential_address(&authority.pubkey());
    let (schema, _) = att::schema_address(&credential);
    let ix = create_credential_ix(&authority.pubkey(), &credential, signers);
    send(svm, &[ix], authority, &[authority]).expect("create credential");
    let ix = create_schema_ix(&authority.pubkey(), &credential, &schema);
    send(svm, &[ix], authority, &[authority]).expect("create schema");
    (credential, schema)
}

// ---------------------------------------------------------------------------
// Upgradeable program loading
// ---------------------------------------------------------------------------

/// ProgramData PDA of an upgradeable program: [program_id] under the
/// BPF upgradeable loader.
pub fn program_data_address(program_id: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[program_id.as_ref()], &bpf_loader_upgradeable::ID).0
}

/// Byte range of `upgrade_authority_address` in a ProgramData account:
/// bincode UpgradeableLoaderState::ProgramData = u32 tag (3) | u64 slot |
/// Option<Pubkey> (u8 tag + 32 bytes), then the ELF.
const PD_AUTHORITY_TAG: usize = 12;
const PD_METADATA_LEN: usize = 45;

/// Load `so` at `program_id` under the BPF upgradeable loader (Program +
/// ProgramData accounts) with the given upgrade authority; `None` = final.
/// LiteSVM's `add_program` already writes the upgradeable layout but with no
/// authority, so we patch the ProgramData's authority field in place.
pub fn add_upgradeable_program(
    svm: &mut LiteSVM,
    program_id: &Pubkey,
    so: &[u8],
    upgrade_authority: Option<&Pubkey>,
) {
    svm.add_program(*program_id, so).unwrap();
    set_upgrade_authority(svm, program_id, upgrade_authority);
}

/// Rewrite the upgrade authority stored in `program_id`'s ProgramData.
pub fn set_upgrade_authority(
    svm: &mut LiteSVM,
    program_id: &Pubkey,
    upgrade_authority: Option<&Pubkey>,
) {
    let pd = program_data_address(program_id);
    let mut acct = svm.get_account(&pd).expect("ProgramData account");
    assert_eq!(acct.owner, bpf_loader_upgradeable::ID);
    assert_eq!(acct.data[..4], 3u32.to_le_bytes(), "ProgramData tag");
    let field = &mut acct.data[PD_AUTHORITY_TAG..PD_METADATA_LEN];
    match upgrade_authority {
        Some(a) => {
            field[0] = 1;
            field[1..].copy_from_slice(a.as_ref());
        }
        None => field.fill(0),
    }
    svm.set_account(pd, acct).unwrap();
}

/// The upgrade authority currently stored in `program_id`'s ProgramData.
pub fn upgrade_authority(svm: &LiteSVM, program_id: &Pubkey) -> Option<Pubkey> {
    let acct = svm.get_account(&program_data_address(program_id))?;
    let field = &acct.data[PD_AUTHORITY_TAG..PD_METADATA_LEN];
    (field[0] == 1).then(|| Pubkey::try_from(&field[1..]).unwrap())
}
