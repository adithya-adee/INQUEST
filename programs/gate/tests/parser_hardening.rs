//! Adversarial tests for the frozen attestation parser
//! (`parse_attestation`, `parse_inquest_data`, `is_valid_asset_id`), checked
//! against docs/contract/onchain-v1.md §4 and §5 rather than against the code.
//!
//! Randomized cases use a seeded xorshift PRNG (no extra crates), so every run
//! is deterministic and a failure names the seed/iteration that produced it.
//!
//! Core property used throughout: the v1 encoding is canonical, so any buffer
//! the parser accepts must re-encode to exactly the same bytes. That makes
//! "different bytes decode to the same fields" impossible to miss.

mod common;

use std::panic::{catch_unwind, AssertUnwindSafe};

use anchor_lang::prelude::Pubkey;
use common::{encode, pass_fields, Fields};
use inquest_gate::{
    attestation::{self as att, AttestationView, InquestData},
    constants::*,
};

const FIXTURE: &str = include_str!("../../../fixtures/vectors/attestation.json");
const MALFORMED_CODE: u32 = 6008;

// ---------------------------------------------------------------------------
// Deterministic PRNG (xorshift64*)
// ---------------------------------------------------------------------------

struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Rng(seed.max(1))
    }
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
    fn range(&mut self, lo: usize, hi_inclusive: usize) -> usize {
        lo + self.below(hi_inclusive - lo + 1)
    }
    fn byte(&mut self) -> u8 {
        self.next_u64() as u8
    }
    fn bytes(&mut self, n: usize) -> Vec<u8> {
        (0..n).map(|_| self.byte()).collect()
    }
    fn chance(&mut self, pct: usize) -> bool {
        self.below(100) < pct
    }
}

const ASSET_CHARSET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-";

fn rand_asset_id(rng: &mut Rng) -> String {
    let len = match rng.below(10) {
        0 => 1,
        1 => 64,
        _ => rng.range(1, 64),
    };
    // First and last byte must be alphanumeric (no leading/trailing '-').
    let alnum = &ASSET_CHARSET[..ASSET_CHARSET.len() - 1];
    (0..len)
        .map(|i| {
            let set = if i == 0 || i == len - 1 {
                alnum
            } else {
                ASSET_CHARSET
            };
            set[rng.below(set.len())] as char
        })
        .collect()
}

/// Random UTF-8: empty, ASCII, NUL, 2/3/4-byte chars, BOM, U+10FFFF, and
/// occasionally > 255 bytes so the second length-prefix byte is exercised.
fn rand_string(rng: &mut Rng) -> String {
    const POOL: &[char] = &[
        'a',
        'Z',
        '0',
        ' ',
        '-',
        '_',
        '\0',
        '\n',
        'é',
        'ß',
        '€',
        '中',
        '😀',
        '\u{FEFF}',
        '\u{10FFFF}',
        '\u{7F}',
        '\u{80}',
        '\u{7FF}',
        '\u{800}',
        '\u{FFFF}',
        '\u{10000}',
    ];
    let n = match rng.below(10) {
        0 => 0,
        1 => rng.range(100, 300),
        _ => rng.range(1, 24),
    };
    (0..n).map(|_| POOL[rng.below(POOL.len())]).collect()
}

fn rand_u64(rng: &mut Rng) -> u64 {
    match rng.below(6) {
        0 => 0,
        1 => u64::MAX,
        2 => u64::MAX - 1,
        3 => 1u64 << 53, // first integer JS Number cannot hold exactly + 0
        _ => rng.next_u64(),
    }
}

fn rand_i64(rng: &mut Rng) -> i64 {
    match rng.below(6) {
        0 => i64::MIN,
        1 => i64::MAX,
        2 => 0,
        3 => -1,
        _ => rng.next_u64() as i64,
    }
}

fn rand_u32(rng: &mut Rng) -> u32 {
    match rng.below(5) {
        0 => 0,
        1 => u32::MAX,
        2 => 0b0111_1111,
        _ => rng.next_u64() as u32,
    }
}

fn rand_fields(rng: &mut Rng) -> Fields {
    Fields {
        overall: rng.byte(),
        tier: rng.byte(),
        checks_bitmap: rand_u32(rng),
        nav_total_minor: rand_u64(rng),
        as_of: rand_i64(rng),
        evidence_root: rng.bytes(32),
        inputs_hash: rng.bytes(32),
        asset_id: rand_asset_id(rng),
        code_hash: rand_string(rng),
        nav_currency: rand_string(rng),
        method_version: rand_string(rng),
    }
}

fn rand_pubkey(rng: &mut Rng) -> Pubkey {
    Pubkey::new_from_array(rng.bytes(32).try_into().unwrap())
}

// ---------------------------------------------------------------------------
// Account layout (doc §5), built independently of the parser
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
struct Header {
    nonce: Pubkey,
    credential: Pubkey,
    schema: Pubkey,
    signer: Pubkey,
    expiry: i64,
    token_account: Pubkey,
}

fn rand_header(rng: &mut Rng) -> Header {
    Header {
        nonce: rand_pubkey(rng),
        credential: rand_pubkey(rng),
        schema: rand_pubkey(rng),
        signer: rand_pubkey(rng),
        expiry: rand_i64(rng),
        token_account: if rng.chance(50) {
            Pubkey::default()
        } else {
            rand_pubkey(rng)
        },
    }
}

fn build_account(h: &Header, data: &[u8]) -> Vec<u8> {
    let mut raw = vec![2u8]; // discriminator per doc §5
    raw.extend_from_slice(h.nonce.as_ref());
    raw.extend_from_slice(h.credential.as_ref());
    raw.extend_from_slice(h.schema.as_ref());
    raw.extend_from_slice(&(data.len() as u32).to_le_bytes());
    raw.extend_from_slice(data);
    raw.extend_from_slice(h.signer.as_ref());
    raw.extend_from_slice(&h.expiry.to_le_bytes());
    raw.extend_from_slice(h.token_account.as_ref());
    assert_eq!(raw.len(), 173 + data.len(), "doc §5: total = 173 + N");
    raw
}

/// Encoder that takes raw bytes for every string so invalid UTF-8 can be
/// placed in any field. Same layout as `common::encode` (doc §4).
fn encode_raw(f: &Fields, strs: [&[u8]; 4]) -> Vec<u8> {
    let mut d = Vec::new();
    d.push(f.overall);
    d.push(f.tier);
    d.extend_from_slice(&f.checks_bitmap.to_le_bytes());
    d.extend_from_slice(&f.nav_total_minor.to_le_bytes());
    d.extend_from_slice(&f.as_of.to_le_bytes());
    for v in [&f.evidence_root[..], &f.inputs_hash[..]]
        .into_iter()
        .chain(strs)
    {
        d.extend_from_slice(&(v.len() as u32).to_le_bytes());
        d.extend_from_slice(v);
    }
    d
}

/// Offsets of the six u32 length prefixes in `encode(f)`.
fn prefix_offsets(f: &Fields) -> [usize; 6] {
    let a = 94;
    let b = a + 4 + f.asset_id.len();
    let c = b + 4 + f.code_hash.len();
    let d = c + 4 + f.nav_currency.len();
    [22, 58, a, b, c, d]
}

// ---------------------------------------------------------------------------
// Comparison helpers
// ---------------------------------------------------------------------------

fn assert_fields_eq(d: &InquestData<'_>, f: &Fields, ctx: &str) {
    assert_eq!(d.overall, f.overall, "{ctx}: overall");
    assert_eq!(d.tier, f.tier, "{ctx}: tier");
    assert_eq!(d.checks_bitmap, f.checks_bitmap, "{ctx}: checks_bitmap");
    assert_eq!(d.nav_total_minor, f.nav_total_minor, "{ctx}: nav");
    assert_eq!(d.as_of, f.as_of, "{ctx}: as_of");
    assert_eq!(&d.evidence_root[..], &f.evidence_root[..], "{ctx}: root");
    assert_eq!(&d.inputs_hash[..], &f.inputs_hash[..], "{ctx}: inputs");
    assert_eq!(d.asset_id, f.asset_id, "{ctx}: asset_id");
    assert_eq!(d.code_hash, f.code_hash, "{ctx}: code_hash");
    assert_eq!(d.nav_currency, f.nav_currency, "{ctx}: currency");
    assert_eq!(d.method_version, f.method_version, "{ctx}: method");
}

fn assert_view_eq(v: &AttestationView<'_>, h: &Header, data: &[u8], ctx: &str) {
    assert_eq!(v.nonce, h.nonce, "{ctx}: nonce");
    assert_eq!(v.credential, h.credential, "{ctx}: credential");
    assert_eq!(v.schema, h.schema, "{ctx}: schema");
    assert_eq!(v.data, data, "{ctx}: data");
    assert_eq!(v.signer, h.signer, "{ctx}: signer");
    assert_eq!(v.expiry, h.expiry, "{ctx}: expiry");
    assert_eq!(v.token_account, h.token_account, "{ctx}: token_account");
}

fn fields_of(d: &InquestData<'_>) -> Fields {
    Fields {
        overall: d.overall,
        tier: d.tier,
        checks_bitmap: d.checks_bitmap,
        nav_total_minor: d.nav_total_minor,
        as_of: d.as_of,
        evidence_root: d.evidence_root.to_vec(),
        inputs_hash: d.inputs_hash.to_vec(),
        asset_id: d.asset_id.into(),
        code_hash: d.code_hash.into(),
        nav_currency: d.nav_currency.into(),
        method_version: d.method_version.into(),
    }
}

fn header_of(v: &AttestationView<'_>) -> Header {
    Header {
        nonce: v.nonce,
        credential: v.credential,
        schema: v.schema,
        signer: v.signer,
        expiry: v.expiry,
        token_account: v.token_account,
    }
}

/// Everything the gate would see, owned, for equality checks.
#[derive(Debug, PartialEq, Eq)]
struct Decoded {
    header: Header,
    data: Vec<u8>,
    fields: String, // Debug of Fields (Fields has no PartialEq)
}

fn is_malformed(e: &anchor_lang::error::Error) -> bool {
    match e {
        anchor_lang::error::Error::AnchorError(a) => a.error_code_number == MALFORMED_CODE,
        _ => false,
    }
}

/// Parse `raw` as a full account, never letting a panic escape unnoticed.
/// Returns None on rejection. Any accepted buffer must be canonical.
fn decode_account(raw: &[u8], ctx: &str) -> Option<Decoded> {
    let r = catch_unwind(AssertUnwindSafe(|| match att::parse_attestation(raw) {
        Err(e) => {
            assert!(is_malformed(&e), "{ctx}: wrong error {e:?}");
            None
        }
        Ok(v) => {
            assert_eq!(build_account(&header_of(&v), v.data), raw, "{ctx}: view");
            match att::parse_inquest_data(v.data) {
                Err(e) => {
                    assert!(is_malformed(&e), "{ctx}: wrong error {e:?}");
                    None
                }
                Ok(d) => {
                    let f = fields_of(&d);
                    assert_eq!(encode(&f), v.data, "{ctx}: accepted non-canonical data");
                    Some(Decoded {
                        header: header_of(&v),
                        data: v.data.to_vec(),
                        fields: format!("{f:?}"),
                    })
                }
            }
        }
    }));
    match r {
        Ok(x) => x,
        Err(_) => panic!("{ctx}: parser PANICKED on {}", common::hex(raw)),
    }
}

/// Same for `data` alone. Returns true when accepted.
fn data_accepted(data: &[u8], ctx: &str) -> bool {
    let r = catch_unwind(AssertUnwindSafe(|| match att::parse_inquest_data(data) {
        Err(e) => {
            assert!(is_malformed(&e), "{ctx}: wrong error {e:?}");
            false
        }
        Ok(d) => {
            assert_eq!(encode(&fields_of(&d)), data, "{ctx}: non-canonical");
            true
        }
    }));
    match r {
        Ok(x) => x,
        Err(_) => panic!(
            "{ctx}: parse_inquest_data PANICKED on {}",
            common::hex(data)
        ),
    }
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

fn fixture_account() -> Vec<u8> {
    let v: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
    unhex(v["account_hex"].as_str().unwrap())
}

// ---------------------------------------------------------------------------
// Round trip
// ---------------------------------------------------------------------------

#[test]
fn fixture_account_parses_to_fixture_fields() {
    let v: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
    let raw = fixture_account();
    let data = unhex(v["data_hex"].as_str().unwrap());
    assert_eq!(raw.len(), 350, "doc §5 fixture size");
    assert_eq!(data.len(), 177, "doc §4 fixture size");
    let view = att::parse_attestation(&raw).unwrap();
    assert_eq!(view.data, &data[..]);
    let d = att::parse_inquest_data(view.data).unwrap();
    let f = &v["fields"];
    assert_eq!(d.overall as u64, f["overall"].as_u64().unwrap());
    assert_eq!(d.tier as u64, f["tier"].as_u64().unwrap());
    assert_eq!(d.checks_bitmap as u64, f["checks_bitmap"].as_u64().unwrap());
    assert_eq!(
        d.nav_total_minor.to_string(),
        f["nav_total_minor"].as_str().unwrap()
    );
    assert_eq!(d.as_of, f["as_of"].as_i64().unwrap());
    assert_eq!(common::hex(&d.evidence_root), f["evidence_root_hex"]);
    assert_eq!(common::hex(&d.inputs_hash), f["inputs_hash_hex"]);
    assert_eq!(d.asset_id, f["asset_id"]);
    assert_eq!(d.code_hash, f["code_hash"]);
    assert_eq!(d.nav_currency, f["nav_currency"]);
    assert_eq!(d.method_version, f["method_version"]);
    assert_eq!(view.expiry, v["expiry"].as_i64().unwrap());
    assert_eq!(view.token_account, Pubkey::default());
}

#[test]
fn random_round_trip_data_and_account() {
    let mut rng = Rng::new(0xC0FFEE);
    for i in 0..5000 {
        let f = rand_fields(&mut rng);
        let ctx = format!("round trip #{i}");
        let data = encode(&f);
        let d = att::parse_inquest_data(&data).unwrap_or_else(|e| panic!("{ctx}: {e:?} {f:?}"));
        assert_fields_eq(&d, &f, &ctx);

        let h = rand_header(&mut rng);
        let raw = build_account(&h, &data);
        let v = att::parse_attestation(&raw).unwrap_or_else(|e| panic!("{ctx}: {e:?}"));
        assert_view_eq(&v, &h, &data, &ctx);
        let d = att::parse_inquest_data(v.data).unwrap();
        assert_fields_eq(&d, &f, &ctx);
    }
}

#[test]
fn account_with_empty_or_arbitrary_data_parses_at_account_level() {
    // §5 layout is independent of §4: parse_attestation must accept N = 0 and
    // arbitrary data; only parse_inquest_data judges the payload.
    let mut rng = Rng::new(7);
    for n in [0usize, 1, 93, 94, 177, 1000] {
        let h = rand_header(&mut rng);
        let data = rng.bytes(n);
        let raw = build_account(&h, &data);
        let v = att::parse_attestation(&raw).unwrap();
        assert_view_eq(&v, &h, &data, &format!("N={n}"));
    }
    assert!(att::parse_inquest_data(&[]).is_err());
}

// ---------------------------------------------------------------------------
// Truncation and trailing bytes
// ---------------------------------------------------------------------------

fn sample_valid(rng: &mut Rng, n: usize) -> Vec<(Header, Fields)> {
    let mut out = vec![(
        rand_header(rng),
        pass_fields(), // the fixture's fields
    )];
    // Minimal-size case: 1-char asset_id, empty strings.
    let mut small = pass_fields();
    small.asset_id = "A".into();
    small.code_hash.clear();
    small.nav_currency.clear();
    small.method_version.clear();
    out.push((rand_header(rng), small));
    for _ in 0..n {
        out.push((rand_header(rng), rand_fields(rng)));
    }
    out
}

#[test]
fn every_strict_prefix_is_rejected() {
    let mut rng = Rng::new(0x7121);
    let mut cases = sample_valid(&mut rng, 60);
    let fx = fixture_account();
    for (h, f) in cases.drain(..) {
        let data = encode(&f);
        for cut in 0..data.len() {
            assert!(
                !data_accepted(&data[..cut], "data prefix"),
                "data prefix {cut}/{} accepted",
                data.len()
            );
        }
        let raw = build_account(&h, &data);
        for cut in 0..raw.len() {
            assert!(
                decode_account(&raw[..cut], "account prefix").is_none(),
                "account prefix {cut}/{} accepted",
                raw.len()
            );
        }
    }
    for cut in 0..fx.len() {
        assert!(
            att::parse_attestation(&fx[..cut]).is_err(),
            "fixture cut {cut}"
        );
    }
}

#[test]
fn trailing_bytes_are_rejected() {
    let mut rng = Rng::new(0x7A11);
    for (h, f) in sample_valid(&mut rng, 60) {
        let data = encode(&f);
        for extra in 1..=8 {
            let tail = rng.bytes(extra);
            // Extra bytes after the data (data_len unchanged): account layer.
            let mut raw = build_account(&h, &data);
            raw.extend_from_slice(&tail);
            assert!(
                att::parse_attestation(&raw).is_err(),
                "account + {extra} bytes accepted"
            );
            // Extra bytes inside data (data_len grows): data layer.
            let mut long = data.clone();
            long.extend_from_slice(&tail);
            assert!(
                !data_accepted(&long, "data + tail"),
                "data + {extra} accepted"
            );
            let raw = build_account(&h, &long);
            assert!(att::parse_attestation(&raw).is_ok());
            assert!(decode_account(&raw, "account(data + tail)").is_none());
        }
    }
    // Trailing zeros specifically (what a realloc'd / padded account looks like).
    let mut fx = fixture_account();
    fx.push(0);
    assert!(att::parse_attestation(&fx).is_err());
}

// ---------------------------------------------------------------------------
// Length-prefix attacks
// ---------------------------------------------------------------------------

#[test]
fn hash_fields_must_be_exactly_32_bytes() {
    // Well-formed encodings (consistent prefix + bytes) of wrong-length hashes.
    for len in [0usize, 1, 31, 33, 64, 300] {
        for which in 0..2 {
            let mut f = pass_fields();
            let v = vec![0xAB; len];
            if which == 0 {
                f.evidence_root = v;
            } else {
                f.inputs_hash = v;
            }
            assert!(
                !data_accepted(&encode(&f), "hash len"),
                "hash field {which} with {len} bytes accepted"
            );
        }
    }
}

#[test]
fn overwritten_length_prefixes_are_rejected_without_panic() {
    let f = pass_fields();
    let data = encode(&f);
    let offs = prefix_offsets(&f);
    for (k, &off) in offs.iter().enumerate() {
        let orig = u32::from_le_bytes(data[off..off + 4].try_into().unwrap());
        let remaining = (data.len() - off - 4) as u32;
        for bad in [
            0,
            1,
            31,
            33,
            orig.wrapping_sub(1),
            orig + 1,
            remaining,
            remaining + 1,
            remaining + 4,
            0x7FFF_FFFF,
            0x8000_0000,
            u32::MAX - 3,
            u32::MAX - 1,
            u32::MAX,
        ] {
            if bad == orig {
                continue;
            }
            let mut d = data.clone();
            d[off..off + 4].copy_from_slice(&bad.to_le_bytes());
            assert!(
                !data_accepted(&d, "prefix attack"),
                "prefix #{k} at {off}: {orig} -> {bad} accepted"
            );
            let raw = build_account(&rand_header(&mut Rng::new(bad as u64 + 1)), &d);
            assert!(decode_account(&raw, "prefix attack (account)").is_none());
        }
    }
}

#[test]
fn string_length_past_end_and_huge_lengths_on_short_buffers() {
    // Buffer ends right after a length prefix that claims more bytes.
    let f = pass_fields();
    let data = encode(&f);
    for &off in &prefix_offsets(&f) {
        for claim in [1u32, 32, 1000, u32::MAX] {
            let mut d = data[..off].to_vec();
            d.extend_from_slice(&claim.to_le_bytes());
            assert!(!data_accepted(&d, "claim past end"));
            // ...and with a few bytes present but fewer than claimed.
            d.extend_from_slice(&[b'A'; 3]);
            assert!(!data_accepted(&d, "claim past end + 3"));
        }
    }
}

#[test]
fn account_data_len_attacks_are_rejected_without_panic() {
    let fx = fixture_account();
    let n = u32::from_le_bytes(fx[97..101].try_into().unwrap());
    let avail = (fx.len() - 101) as u32;
    for bad in [
        0,
        1,
        n - 1,
        n + 1,
        n + 72,
        avail,
        avail - 71,
        avail + 1,
        0x7FFF_FFFF,
        0x8000_0000,
        u32::MAX - 100,
        u32::MAX,
    ] {
        let mut raw = fx.clone();
        raw[97..101].copy_from_slice(&bad.to_le_bytes());
        assert!(
            decode_account(&raw, "data_len attack").is_none(),
            "data_len {n} -> {bad} accepted"
        );
    }
    // Header-only buffers claiming u32::MAX bytes.
    let mut raw = vec![2u8];
    raw.extend_from_slice(&[0u8; 96]);
    raw.extend_from_slice(&u32::MAX.to_le_bytes());
    assert!(decode_account(&raw, "u32::MAX header only").is_none());
    raw.extend_from_slice(&[0u8; 72]);
    assert!(decode_account(&raw, "u32::MAX + 72").is_none());
}

// ---------------------------------------------------------------------------
// Garbage
// ---------------------------------------------------------------------------

#[test]
fn random_garbage_never_panics() {
    let mut rng = Rng::new(0x6A7BA6E);
    for i in 0..20_000 {
        let len = rng.below(600);
        let mut buf = rng.bytes(len);
        decode_account(&buf, &format!("garbage #{i}"));
        data_accepted(&buf, &format!("garbage data #{i}"));
        // Biased: valid discriminator + self-consistent data_len, so the
        // payload reaches parse_inquest_data.
        if buf.len() >= 173 {
            buf[0] = 2;
            let n = (buf.len() - 173) as u32;
            buf[97..101].copy_from_slice(&n.to_le_bytes());
            assert!(att::parse_attestation(&buf).is_ok(), "#{i} consistent");
            decode_account(&buf, &format!("biased garbage #{i}"));
        }
    }
}

#[test]
fn structured_garbage_data_never_panics_and_accepts_only_canonical() {
    // Correct fixed part + 32-byte hash prefixes, random string prefixes and
    // bytes. Reaches the UTF-8, charset and trailing-byte checks often.
    let mut rng = Rng::new(0x57_2C7);
    let mut accepted = 0;
    for i in 0..30_000 {
        let mut d = rng.bytes(22);
        for _ in 0..2 {
            d.extend_from_slice(&32u32.to_le_bytes());
            d.extend(rng.bytes(32));
        }
        for s in 0..4 {
            let len = rng.below(12);
            let claim = if rng.chance(85) {
                len as u32
            } else {
                rng.next_u64() as u32 % 16
            };
            d.extend_from_slice(&claim.to_le_bytes());
            let body: Vec<u8> = if s == 0 && rng.chance(70) {
                (0..len)
                    .map(|_| ASSET_CHARSET[rng.below(ASSET_CHARSET.len())])
                    .collect()
            } else if rng.chance(60) {
                (0..len).map(|_| rng.range(0x20, 0x7E) as u8).collect()
            } else {
                rng.bytes(len)
            };
            d.extend(body);
        }
        if rng.chance(5) {
            let n = rng.range(1, 4);
            d.extend(rng.bytes(n));
        }
        if data_accepted(&d, &format!("structured #{i}")) {
            accepted += 1;
        }
    }
    // Sanity: the generator must actually reach the accept path.
    assert!(
        accepted > 1000,
        "only {accepted} accepted; generator too weak"
    );
}

// ---------------------------------------------------------------------------
// Single-byte mutation
// ---------------------------------------------------------------------------

fn check_all_mutations(raw: &[u8], values_per_byte: &[u8], ctx: &str) -> (usize, usize) {
    let original = decode_account(raw, ctx).expect("original must decode");
    let (mut rejected, mut changed) = (0, 0);
    for pos in 0..raw.len() {
        for &x in values_per_byte {
            let mut m = raw.to_vec();
            m[pos] ^= x;
            if m[pos] == raw[pos] {
                continue;
            }
            match decode_account(&m, ctx) {
                None => rejected += 1,
                Some(d) => {
                    assert_ne!(
                        d, original,
                        "{ctx}: byte {pos} ^ {x:#04x} decodes to the SAME fields"
                    );
                    changed += 1;
                }
            }
        }
    }
    (rejected, changed)
}

#[test]
fn single_byte_mutation_of_fixture_rejects_or_changes_fields() {
    let fx = fixture_account();
    let all: Vec<u8> = (1..=255).collect();
    let (rejected, changed) = check_all_mutations(&fx, &all, "fixture");
    assert_eq!(rejected + changed, fx.len() * 255);
    // Mutations of the discriminator, every length prefix and every asset_id
    // byte that leaves the charset must be among the rejections.
    assert!(rejected > 0 && changed > 0);
    for pos in [0usize, 97, 98, 99, 100] {
        for x in 1..=255u8 {
            let mut m = fx.clone();
            m[pos] ^= x;
            assert!(decode_account(&m, "header").is_none(), "pos {pos} ^ {x}");
        }
    }
}

#[test]
fn single_byte_mutation_of_random_accounts_rejects_or_changes_fields() {
    let mut rng = Rng::new(0x5EED);
    for i in 0..40 {
        let f = rand_fields(&mut rng);
        let raw = build_account(&rand_header(&mut rng), &encode(&f));
        let xs = [0x01, 0x80, 0xFF, rng.byte() | 1];
        check_all_mutations(&raw, &xs, &format!("random account #{i}"));
    }
}

// ---------------------------------------------------------------------------
// UTF-8 and asset_id charset
// ---------------------------------------------------------------------------

const BAD_UTF8: &[&[u8]] = &[
    &[0xFF],
    &[0xFE],
    &[0x80],                   // lone continuation byte
    &[0xC0, 0x80],             // overlong NUL
    &[0xC1, 0xBF],             // overlong
    &[0xE0, 0x80, 0xAF],       // overlong '/'
    &[0xED, 0xA0, 0x80],       // UTF-16 surrogate U+D800
    &[0xED, 0xBF, 0xBF],       // surrogate U+DFFF
    &[0xF4, 0x90, 0x80, 0x80], // > U+10FFFF
    &[0xF5, 0x80, 0x80, 0x80],
    &[0xF8, 0x88, 0x80, 0x80, 0x80], // 5-byte form
    &[0xE2, 0x82],                   // truncated '€'
    &[b'I', b'N', b'R', 0xC3],       // valid prefix, truncated tail
    &[0xF0, 0x9F, 0x98],             // truncated emoji
];

#[test]
fn invalid_utf8_in_each_string_field_is_rejected() {
    let f = pass_fields();
    let base: [Vec<u8>; 4] = [
        f.asset_id.clone().into_bytes(),
        f.code_hash.clone().into_bytes(),
        f.nav_currency.clone().into_bytes(),
        f.method_version.clone().into_bytes(),
    ];
    // Control: encode_raw with the original strings == encode.
    let ok = [&base[0][..], &base[1][..], &base[2][..], &base[3][..]];
    assert_eq!(encode_raw(&f, ok), encode(&f));
    for field in 0..4 {
        for bad in BAD_UTF8 {
            for placement in 0..3 {
                let mut s = base[field].clone();
                match placement {
                    0 => s = bad.to_vec(),
                    1 => {
                        let mut t = bad.to_vec();
                        t.extend_from_slice(&s);
                        s = t;
                    }
                    _ => s.extend_from_slice(bad),
                }
                let mut strs = [&base[0][..], &base[1][..], &base[2][..], &base[3][..]];
                strs[field] = &s;
                let d = encode_raw(&f, strs);
                assert!(
                    !data_accepted(&d, "bad utf8"),
                    "field {field} with {bad:02x?} (placement {placement}) accepted"
                );
            }
        }
    }
}

#[test]
fn asset_id_exhaustive_single_bytes_and_chars() {
    for b in 0u8..=255 {
        let expect = b.is_ascii_uppercase() || b.is_ascii_digit(); // "-" alone is invalid
        if let Ok(s) = std::str::from_utf8(&[b]) {
            assert_eq!(att::is_valid_asset_id(s), expect, "byte {b:#04x}");
        }
        let f = pass_fields();
        let strs: [&[u8]; 4] = [
            &[b],
            f.code_hash.as_bytes(),
            f.nav_currency.as_bytes(),
            f.method_version.as_bytes(),
        ];
        let d = encode_raw(&f, strs);
        assert_eq!(data_accepted(&d, "1-byte id"), expect, "byte {b:#04x}");
    }
    for cp in 0x80u32..0x3_0000 {
        if let Some(c) = char::from_u32(cp) {
            let s = c.to_string();
            assert!(!att::is_valid_asset_id(&s), "U+{cp:04X}");
            assert!(
                !att::is_valid_asset_id(&format!("INQ{s}")),
                "INQ+U+{cp:04X}"
            );
        }
    }
}

#[test]
fn asset_id_charset_edge_cases() {
    let reject = [
        "",
        "inq-in-2026-0001",
        "INQ-in-2026-0001",
        "INQ IN",
        " INQ",
        "INQ ",
        "INQ_IN",
        "INQ.IN",
        "INQ/IN",
        "INQ+IN",
        "INQ:IN",
        "INQ\0",
        "INQ\t",
        "INQ\n",
        "ＩＮＱ",        // fullwidth Latin
        "\u{0410}SSET",  // Cyrillic A
        "\u{0391}SSET",  // Greek Alpha
        "INQ\u{2010}IN", // Unicode hyphen
        "INQ\u{2011}IN", // non-breaking hyphen
        "INQ\u{2212}IN", // minus sign
        "INQ\u{2013}IN", // en dash
        "\u{FF11}23",    // fullwidth digit
        "\u{0661}23",    // Arabic-Indic digit
        "A\u{0301}",     // combining acute
        "INQ\u{200B}",   // zero-width space
        "\u{FEFF}INQ",   // BOM
        "\u{212A}ELVIN", // Kelvin sign (uppercases to K)
        "\u{0130}",      // dotted capital I
    ];
    for s in reject {
        assert!(!att::is_valid_asset_id(s), "{s:?} accepted");
        let mut f = pass_fields();
        f.asset_id = s.into();
        assert!(
            !data_accepted(&encode(&f), "edge"),
            "{s:?} accepted by parser"
        );
    }

    let accept_ids = ["A", "0", "A-B", "A--B", "Z9", "INQ-IN-2026-0001"];
    for s in ["-", "---", "-A-", "-A", "A-"] {
        assert!(
            !att::is_valid_asset_id(s),
            "{s:?} accepted (leading/trailing hyphen)"
        );
    }
    for s in accept_ids {
        assert!(att::is_valid_asset_id(s), "{s:?} rejected");
    }

    // Length: bytes, not chars. 64 accepted, 0 and 65 rejected, through both
    // the predicate and the parser.
    for (len, ok) in [
        (1usize, true),
        (63, true),
        (64, true),
        (65, false),
        (255, false),
        (1000, false),
    ] {
        let s = "7".repeat(len);
        assert_eq!(att::is_valid_asset_id(&s), ok, "len {len}");
        let mut f = pass_fields();
        f.asset_id = s;
        assert_eq!(data_accepted(&encode(&f), "len"), ok, "parser len {len}");
    }
    // 63 ASCII + one 2-byte char: 64 chars by count but 65 bytes; invalid anyway.
    assert!(!att::is_valid_asset_id(&format!("{}É", "A".repeat(63))));
}

// ---------------------------------------------------------------------------
// Discriminator
// ---------------------------------------------------------------------------

#[test]
fn only_discriminator_2_is_accepted() {
    let fx = fixture_account();
    for disc in 0u8..=255 {
        let mut raw = fx.clone();
        raw[0] = disc;
        let r = att::parse_attestation(&raw);
        if disc == SAS_ATTESTATION_DISCRIMINATOR {
            assert!(r.is_ok());
        } else {
            let e = r.expect_err("non-2 discriminator accepted");
            assert!(is_malformed(&e), "disc {disc}: {e:?}");
        }
    }
    for disc in [0u8, 1, 3, 255] {
        let mut raw = fx.clone();
        raw[0] = disc;
        assert!(att::parse_attestation(&raw).is_err(), "disc {disc}");
    }
    assert_eq!(SAS_ATTESTATION_DISCRIMINATOR, 2, "doc §5");
}

// ---------------------------------------------------------------------------
// Spec gaps (documented behaviour; see docs/contract/test-findings.md)
// ---------------------------------------------------------------------------

/// Doc §4 lists value rules (overall 1..=3, tier 1..=4, code_hash 40 hex,
/// nav_currency ISO 4217) but only the hash length is a MUST. The parser
/// enforces only that. This test pins the current behaviour so a change to
/// the parser is a visible, deliberate decision. The gate (step 2) must not
/// treat a parsed attestation as range-checked: tier 0 satisfies
/// `tier <= max_tier`.
#[test]
fn spec_gap_parser_does_not_range_check_values() {
    let mut f = pass_fields();
    f.overall = 0;
    f.tier = 0;
    f.code_hash = "not-a-commit".into();
    f.nav_currency = "".into();
    f.method_version = "\u{1F600}".into();
    let d = encode(&f);
    let parsed = att::parse_inquest_data(&d).expect("parser accepts out-of-range values");
    assert_eq!((parsed.overall, parsed.tier), (0, 0));
    for (o, t) in [(255u8, 255u8), (4, 5)] {
        f.overall = o;
        f.tier = t;
        assert!(att::parse_inquest_data(&encode(&f)).is_ok());
    }
}
