//! Adversarial tests for the address derivation chain (doc §3):
//!
//!   asset_id -SHA-256+tag-> asset_hash -PDA(GATE)-> asset_pda
//!            -PDA(SAS, credential, schema)-> attestation
//!
//! Seeds are re-typed here from the spec text (not imported from
//! constants.rs) so a drift in the constants is caught. The SAS cases run the
//! real devnet SAS binary in LiteSVM and complement sas_contract.rs.

mod common;

use std::collections::HashSet;
use std::str::FromStr;

use anchor_lang::prelude::Pubkey;
use common::*;
use inquest_gate::{attestation as att, constants::*};
use solana_signer::Signer;

const FIXTURE: &str = include_str!("../../../fixtures/vectors/attestation.json");

const SPEC_SAS: &str = "22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG";
const SPEC_GATE: &str = "J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG";
const SPEC_EVENT_AUTHORITY: &str = "DzSpKpST2TSyrxokMXchFz3G2yn5WEGoxzpGEUDjCX4g";

struct Rng(u64);
impl Rng {
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next_u64() % n as u64) as usize
    }
    fn pubkey(&mut self) -> Pubkey {
        let mut b = [0u8; 32];
        for c in b.chunks_mut(8) {
            c.copy_from_slice(&self.next_u64().to_le_bytes());
        }
        Pubkey::new_from_array(b)
    }
    fn asset_id(&mut self) -> String {
        const CS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-";
        let len = 1 + self.below(64);
        (0..len).map(|_| CS[self.below(CS.len())] as char).collect()
    }
}

fn pk(s: &str) -> Pubkey {
    Pubkey::from_str(s).unwrap()
}

fn sha256(bytes: &[u8]) -> [u8; 32] {
    solana_sha256_hasher::hash(bytes).to_bytes()
}

/// Spec formula, typed from doc §3 independently of the code.
fn spec_asset_hash(asset_id: &str) -> [u8; 32] {
    let mut pre = b"inquest:asset:v1".to_vec();
    pre.extend_from_slice(asset_id.as_bytes());
    sha256(&pre)
}

fn spec_attestation(credential: &Pubkey, schema: &Pubkey, asset_id: &str) -> Pubkey {
    let gate = pk(SPEC_GATE);
    let sas = pk(SPEC_SAS);
    let (nonce, _) = Pubkey::find_program_address(&[b"asset", &spec_asset_hash(asset_id)], &gate);
    Pubkey::find_program_address(
        &[
            b"attestation",
            credential.as_ref(),
            schema.as_ref(),
            nonce.as_ref(),
        ],
        &sas,
    )
    .0
}

// ---------------------------------------------------------------------------
// Fixture and spec constants
// ---------------------------------------------------------------------------

#[test]
fn derivations_match_shared_fixture() {
    let v: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
    let d = &v["derivation"];
    let s = |x: &serde_json::Value| x.as_str().unwrap().to_string();

    assert_eq!(s(&v["programs"]["sas"]), SAS_PROGRAM_ID.to_string());
    assert_eq!(s(&v["programs"]["gate"]), inquest_gate::ID.to_string());
    assert_eq!(s(&v["keys"]["admin"]), admin().pubkey().to_string());
    assert_eq!(s(&v["keys"]["publisher"]), publisher().pubkey().to_string());

    let admin_key = pk(v["keys"]["admin"].as_str().unwrap());
    let asset_id = d["asset_id"].as_str().unwrap();
    assert_eq!(
        d["asset_hash_domain"].as_str().unwrap().as_bytes(),
        ASSET_HASH_DOMAIN
    );

    let hash = att::asset_hash(asset_id);
    assert_eq!(hex(&hash), s(&d["asset_hash_hex"]));
    let (asset_pda, _) = att::asset_pda(&hash);
    assert_eq!(asset_pda.to_string(), s(&d["asset_pda"]));
    let (cred, _) = att::credential_address(&admin_key);
    assert_eq!(cred.to_string(), s(&d["credential"]));
    let (schema, _) = att::schema_address(&cred);
    assert_eq!(schema.to_string(), s(&d["schema"]));
    let (attn, _) = att::attestation_address(&cred, &schema, &asset_pda);
    assert_eq!(attn.to_string(), s(&d["attestation"]));
    assert_eq!(
        att::attestation_address_for_asset(&cred, &schema, asset_id).to_string(),
        s(&d["attestation"])
    );

    // The account bytes in the fixture carry the same nonce/credential/schema.
    let acct_hex = s(&v["account_hex"]);
    assert_eq!(&acct_hex[2..66], hex(asset_pda.as_ref()));
    assert_eq!(&acct_hex[66..130], hex(cred.as_ref()));
    assert_eq!(&acct_hex[130..194], hex(schema.as_ref()));

    // Schema metadata vs constants.
    let sc = &v["schema"];
    assert_eq!(sc["name"].as_str().unwrap().as_bytes(), SCHEMA_NAME);
    assert_eq!(
        sc["credential_name"].as_str().unwrap().as_bytes(),
        CREDENTIAL_NAME
    );
    assert_eq!(sc["version"].as_u64().unwrap(), SCHEMA_VERSION as u64);
    let layout: Vec<u8> = sc["layout"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_u64().unwrap() as u8)
        .collect();
    assert_eq!(layout, SCHEMA_LAYOUT);
    let names: Vec<&str> = sc["field_names"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_str().unwrap())
        .collect();
    assert_eq!(names, SCHEMA_FIELD_NAMES);
}

#[test]
fn constants_match_spec_text() {
    assert_eq!(SAS_PROGRAM_ID, pk(SPEC_SAS));
    assert_eq!(inquest_gate::ID, pk(SPEC_GATE));
    assert_eq!(SAS_EVENT_AUTHORITY, pk(SPEC_EVENT_AUTHORITY));
    assert_eq!(ASSET_HASH_DOMAIN, b"inquest:asset:v1");
    assert_eq!(ASSET_SEED, b"asset");
    assert_eq!(CONFIG_SEED, b"config");
    assert_eq!(SAS_ATTESTATION_SEED, b"attestation");
    assert_eq!(SAS_CREDENTIAL_SEED, b"credential");
    assert_eq!(SAS_SCHEMA_SEED, b"schema");
    assert_eq!(CREDENTIAL_NAME, b"inquest");
    assert_eq!(SCHEMA_NAME, b"inquest-asset");
    assert_eq!(SCHEMA_VERSION, 1);
    assert_eq!(SCHEMA_LAYOUT, [0, 0, 2, 3, 8, 13, 13, 12, 12, 12, 12]);
    assert_eq!(MAX_ASSET_ID_LEN, 64);

    // Credential / schema re-derived from the spec seeds.
    let sas = pk(SPEC_SAS);
    let a = admin().pubkey();
    let (cred, _) = Pubkey::find_program_address(&[b"credential", a.as_ref(), b"inquest"], &sas);
    assert_eq!(att::credential_address(&a).0, cred);
    let (schema, _) =
        Pubkey::find_program_address(&[b"schema", cred.as_ref(), b"inquest-asset", &[1u8]], &sas);
    assert_eq!(att::schema_address(&cred).0, schema);
}

#[test]
fn full_chain_matches_spec_formula_for_random_inputs() {
    let mut rng = Rng(0xD3_1A7);
    for _ in 0..300 {
        let (c, s, id) = (rng.pubkey(), rng.pubkey(), rng.asset_id());
        assert_eq!(att::asset_hash(&id), spec_asset_hash(&id), "{id}");
        assert_eq!(
            att::attestation_address_for_asset(&c, &s, &id),
            spec_attestation(&c, &s, &id),
            "{id}"
        );
    }
}

#[test]
fn returned_bumps_are_canonical_and_reproduce_the_address() {
    let mut rng = Rng(0xB0B);
    for _ in 0..100 {
        let id = rng.asset_id();
        let h = att::asset_hash(&id);
        let (pda, bump) = att::asset_pda(&h);
        let again =
            Pubkey::create_program_address(&[ASSET_SEED, &h, &[bump]], &inquest_gate::ID).unwrap();
        assert_eq!(again, pda);
        // Canonical = highest bump that is off-curve: no higher bump works.
        for b in (bump as u16 + 1)..=255u16 {
            let b = b as u8;
            assert!(
                Pubkey::create_program_address(&[ASSET_SEED, &h, &[b]], &inquest_gate::ID).is_err(),
                "bump {bump} not canonical for {id}"
            );
        }
        let (c, s) = (rng.pubkey(), rng.pubkey());
        let (a, ab) = att::attestation_address(&c, &s, &pda);
        let again = Pubkey::create_program_address(
            &[
                SAS_ATTESTATION_SEED,
                c.as_ref(),
                s.as_ref(),
                pda.as_ref(),
                &[ab],
            ],
            &SAS_PROGRAM_ID,
        )
        .unwrap();
        assert_eq!(again, a);
    }
}

// ---------------------------------------------------------------------------
// asset_hash
// ---------------------------------------------------------------------------

#[test]
fn asset_hash_is_domain_separated() {
    let mut rng = Rng(0xD0_4A1);
    let tags: [&[u8]; 6] = [
        b"",
        b"inquest:asset:v2",
        b"inquest:asset:v0",
        b"inquest:asset:",
        b"inquest:asset:v1:",
        b"INQUEST:ASSET:V1",
    ];
    for i in 0..500 {
        let id = if i == 0 {
            ASSET_ID.to_string()
        } else {
            rng.asset_id()
        };
        let h = att::asset_hash(&id);
        for tag in tags {
            let mut pre = tag.to_vec();
            pre.extend_from_slice(id.as_bytes());
            assert_ne!(h, sha256(&pre), "{id} collides with tag {tag:?}");
        }
        // Tag appended instead of prepended.
        let mut post = id.as_bytes().to_vec();
        post.extend_from_slice(ASSET_HASH_DOMAIN);
        assert_ne!(h, sha256(&post));
    }
}

#[test]
fn asset_hash_has_no_collisions_over_10k_distinct_ids() {
    let mut rng = Rng(0x10_000);
    let mut ids = HashSet::new();
    // Include adversarially close ids: single-char changes, prefixes, hyphens.
    for s in [
        "A",
        "AA",
        "A-",
        "-A",
        "--",
        "INQ-IN-2026-0001",
        "INQ-IN-2026-0002",
        "INQ-IN-2026-000",
        "INQIN20260001",
    ] {
        ids.insert(s.to_string());
    }
    while ids.len() < 10_000 {
        ids.insert(rng.asset_id());
    }
    let hashes: HashSet<[u8; 32]> = ids.iter().map(|id| att::asset_hash(id)).collect();
    assert_eq!(hashes.len(), ids.len());
    for id in ids.iter().take(200) {
        assert_eq!(att::asset_hash(id), att::asset_hash(id), "unstable");
        assert_eq!(att::asset_hash(id), spec_asset_hash(id));
    }
}

#[test]
fn asset_hash_is_stable() {
    let first = att::asset_hash(ASSET_ID);
    for _ in 0..1000 {
        assert_eq!(att::asset_hash(ASSET_ID), first);
    }
    assert_eq!(
        hex(&first),
        "f171c6e8814c82f413cbcfa78d319043a5f33b3fa1f99d409c4f114edd258c2e"
    );
}

// ---------------------------------------------------------------------------
// Address sensitivity
// ---------------------------------------------------------------------------

#[test]
fn attestation_address_changes_with_any_input() {
    let mut rng = Rng(0xADD7);
    for _ in 0..150 {
        let (c, s, id) = (rng.pubkey(), rng.pubkey(), rng.asset_id());
        let base = att::attestation_address_for_asset(&c, &s, &id);
        let c2 = rng.pubkey();
        let s2 = rng.pubkey();
        let mut id2 = rng.asset_id();
        while id2 == id {
            id2 = rng.asset_id();
        }
        assert_ne!(
            att::attestation_address_for_asset(&c2, &s, &id),
            base,
            "credential"
        );
        assert_ne!(
            att::attestation_address_for_asset(&c, &s2, &id),
            base,
            "schema"
        );
        assert_ne!(
            att::attestation_address_for_asset(&c, &s, &id2),
            base,
            "asset_id"
        );
        // Swapping credential and schema must not land on the same address.
        assert_ne!(
            att::attestation_address_for_asset(&s, &c, &id),
            base,
            "swap"
        );
        // One-bit flips in credential / schema.
        let mut cb = c.to_bytes();
        cb[31] ^= 1;
        assert_ne!(
            att::attestation_address_for_asset(&Pubkey::new_from_array(cb), &s, &id),
            base
        );
        let mut sb = s.to_bytes();
        sb[0] ^= 0x80;
        assert_ne!(
            att::attestation_address_for_asset(&c, &Pubkey::new_from_array(sb), &id),
            base
        );
        // Address is never the nonce itself or one of the inputs.
        let (nonce, _) = att::asset_pda(&att::asset_hash(&id));
        assert!(base != nonce && base != c && base != s);
    }
}

#[test]
fn asset_pda_depends_on_gate_program_id() {
    let mut rng = Rng(0x6A7E);
    let h = att::asset_hash(ASSET_ID);
    let (pda, _) = att::asset_pda(&h);
    assert_eq!(
        pda,
        Pubkey::find_program_address(&[b"asset", &h], &pk(SPEC_GATE)).0
    );
    for other in [SAS_PROGRAM_ID, Pubkey::default()]
        .into_iter()
        .chain((0..20).map(|_| rng.pubkey()))
    {
        let (o, _) = Pubkey::find_program_address(&[ASSET_SEED, &h], &other);
        assert_ne!(o, pda, "program {other}");
    }
    // Wrong seed spelling also changes the address.
    for seed in [&b"assets"[..], b"Asset", b"", b"asset\0"] {
        let (o, _) = Pubkey::find_program_address(&[seed, &h], &inquest_gate::ID);
        assert_ne!(o, pda, "seed {seed:?}");
    }
}

// ---------------------------------------------------------------------------
// Against the real SAS binary
// ---------------------------------------------------------------------------

struct Asset {
    nonce: Pubkey,
    attestation: Pubkey,
}

fn asset(env: &Env, id: &str) -> Asset {
    let (nonce, _) = att::asset_pda(&att::asset_hash(id));
    Asset {
        nonce,
        attestation: att::attestation_address(&env.credential, &env.schema, &nonce).0,
    }
}

fn create(env: &mut Env, nonce: &Pubkey, address: &Pubkey, f: &Fields) -> Result<(), String> {
    let ix = create_attestation_ix(env, nonce, address, &encode(f), EXPIRES_AT);
    let p = env.publisher.insecure_clone();
    send(&mut env.svm, &[ix], &p, &[&p])
}

#[test]
fn attestation_for_a_cannot_be_read_as_b() {
    let mut env = setup();
    let a = asset(&env, ASSET_ID);
    create(&mut env, &a.nonce, &a.attestation, &pass_fields()).expect("create A");
    let acct = env.svm.get_account(&a.attestation).unwrap();
    let view = att::parse_attestation(&acct.data).unwrap();
    assert_eq!(view.nonce, a.nonce);

    let mut rng = Rng(0xAB);
    let mut others: Vec<String> = vec![
        "INQ-IN-2026-0002".into(),
        "INQ-IN-2026-00010".into(),
        "INQ-IN-2026-000".into(),
        "INQ-IN-2026-0001-".into(),
    ];
    others.extend((0..50).map(|_| rng.asset_id()));
    for b_id in others {
        let b = asset(&env, &b_id);
        // The gate's re-derivation for B never yields A's account...
        assert_ne!(
            att::attestation_address_for_asset(&env.credential, &env.schema, &b_id),
            a.attestation,
            "{b_id}"
        );
        // ...nothing lives at B's address...
        assert!(is_gone(&env.svm, &b.attestation), "{b_id}");
        // ...and A's stored nonce does not re-derive to B.
        assert_ne!(
            att::attestation_address(&env.credential, &env.schema, &view.nonce).0,
            b.attestation
        );
    }
    // A's own re-derivation from its stored nonce is self-consistent.
    assert_eq!(
        att::attestation_address(&view.credential, &view.schema, &view.nonce).0,
        a.attestation
    );
}

#[test]
fn sas_does_not_bind_data_asset_id_to_nonce() {
    // SAS never reads `data` semantically: an attestation at A's address may
    // carry asset_id B. Only gate check 6 (AssetMismatch) catches this, so
    // the gate must compare data.asset_id with the requested asset_id.
    let mut env = setup();
    let a = asset(&env, ASSET_ID);
    let mut f = pass_fields();
    f.asset_id = "INQ-IN-2026-0002".into();
    create(&mut env, &a.nonce, &a.attestation, &f).expect("SAS accepts mismatched content");
    let acct = env.svm.get_account(&a.attestation).unwrap();
    let view = att::parse_attestation(&acct.data).unwrap();
    let d = att::parse_inquest_data(view.data).unwrap();
    assert_eq!(view.nonce, a.nonce);
    assert_eq!(d.asset_id, "INQ-IN-2026-0002");
    assert_ne!(
        att::attestation_address_for_asset(&env.credential, &env.schema, d.asset_id),
        a.attestation,
        "data.asset_id does not re-derive to the account it sits in"
    );
}

#[test]
fn sas_rejects_addresses_not_derived_from_the_nonce() {
    let mut env = setup();
    let a = asset(&env, ASSET_ID);
    let (cred, schema) = (env.credential, env.schema);
    let n = a.nonce;
    let mut rng = Rng(0x5A5);

    let mut bad: Vec<(&str, Pubkey)> = vec![
        ("random", rng.pubkey()),
        ("nonce itself", n),
        (
            "credential/schema swapped",
            att::attestation_address(&schema, &cred, &n).0,
        ),
        (
            "derived under gate program",
            Pubkey::find_program_address(
                &[
                    SAS_ATTESTATION_SEED,
                    cred.as_ref(),
                    schema.as_ref(),
                    n.as_ref(),
                ],
                &inquest_gate::ID,
            )
            .0,
        ),
        (
            "other credential",
            att::attestation_address(&rng.pubkey(), &schema, &n).0,
        ),
        (
            "other schema",
            att::attestation_address(&cred, &rng.pubkey(), &n).0,
        ),
        (
            "asset_hash used as nonce",
            att::attestation_address(
                &cred,
                &schema,
                &Pubkey::new_from_array(att::asset_hash(ASSET_ID)),
            )
            .0,
        ),
        (
            "wrong seed",
            Pubkey::find_program_address(
                &[b"attestations", cred.as_ref(), schema.as_ref(), n.as_ref()],
                &SAS_PROGRAM_ID,
            )
            .0,
        ),
    ];
    // A valid but NON-canonical bump for the right seeds.
    let (_, canon) = att::attestation_address(&cred, &schema, &n);
    if let Some(addr) = (0..canon).rev().find_map(|b| {
        Pubkey::create_program_address(
            &[
                SAS_ATTESTATION_SEED,
                cred.as_ref(),
                schema.as_ref(),
                n.as_ref(),
                &[b],
            ],
            &SAS_PROGRAM_ID,
        )
        .ok()
    }) {
        bad.push(("non-canonical bump", addr));
    }

    for (what, addr) in &bad {
        assert_ne!(*addr, a.attestation, "{what}");
        assert!(
            create(&mut env, &n, addr, &pass_fields()).is_err(),
            "SAS accepted address '{what}' for nonce {n}"
        );
        assert!(is_gone(&env.svm, addr), "{what}");
    }
    // Control: the correctly derived address is accepted afterwards.
    create(&mut env, &n, &a.attestation, &pass_fields()).expect("canonical address");
}

#[test]
fn sas_rejects_nonce_of_b_at_address_of_a_and_double_create() {
    // Reverse direction of sas_contract's test (nonce A at address B), plus
    // the attacker case "occupy A's slot with B's nonce".
    let mut env = setup();
    let a = asset(&env, ASSET_ID);
    let b = asset(&env, "INQ-IN-2026-0002");
    assert!(create(&mut env, &b.nonce, &a.attestation, &pass_fields()).is_err());
    assert!(is_gone(&env.svm, &a.attestation));

    // Creating twice at the same address without a close must fail and
    // must not modify the existing account.
    create(&mut env, &a.nonce, &a.attestation, &pass_fields()).expect("first");
    let before = env.svm.get_account(&a.attestation).unwrap().data;
    let mut f = pass_fields();
    f.nav_total_minor = 1;
    assert!(create(&mut env, &a.nonce, &a.attestation, &f).is_err());
    assert_eq!(env.svm.get_account(&a.attestation).unwrap().data, before);
}
