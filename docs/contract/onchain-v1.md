# INQUEST on-chain contract v1

Status: **DRAFT — pending freeze sign-off** (Engineer A + Engineer B). Items marked 🟡 need A's agreement.
Source of truth in code: `programs/gate/src/constants.rs`, `attestation.rs`, `state.rs`, `error.rs`, `events.rs`.
Proven by: `programs/gate/tests/sas_contract.rs` (real devnet SAS binary in LiteSVM).
Shared vector: `fixtures/vectors/attestation.json`.

---

## 1. Roles

```
 Evidence API  → decides   (verdict, NAV, evidence root)          Engineer A
 Publisher     → publishes (SAS Create/Close, signs w/ publisher)  Engineer B
 SAS           → stores    (standard attestation, external)        Solana Foundation
 Gate          → enforces  (require_verified, read-only)           Engineer B
```

The gate never CPIs into SAS. It reads the attestation account's bytes and verifies them itself.

## 2. Programs and keys

| Item | Value |
|---|---|
| SAS program (mainnet = devnet) | `22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG` |
| SAS event authority | `DzSpKpST2TSyrxokMXchFz3G2yn5WEGoxzpGEUDjCX4g` |
| Gate program | `J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG` (keypair outside repo; **never regenerate**) |
| SAS binary in tests | `programs/gate/tests/fixtures/sas.so`, dumped from devnet, sha256 `afacc7215d6ab6759bcf5edb958a1ad1d9de7559d53ac807c6aa4775a1a5a357` |

| Key | Role |
|---|---|
| `admin` | SAS credential authority; gate `Config.admin` |
| `publisher` | only entry in credential `authorized_signers`; pays attestation rent; `Config.expected_signer` |
| `caller` | demo app stand-in |

`admin` ≠ `publisher`: a leaked publisher key cannot change policy or signers.

## 3. PDAs

```
 SAS (standard seeds, fixed by SAS):
   Credential  = PDA(SAS, ["credential",  admin, "inquest"])
   Schema      = PDA(SAS, ["schema",      credential, "inquest-asset", 1u8])
   Attestation = PDA(SAS, ["attestation", credential, schema, nonce])

 Gate (ours):
   Config      = PDA(GATE, ["config"])                    created by init_config
   Asset key   = PDA(GATE, ["asset", asset_hash])         never created; = SAS nonce

 asset_hash = SHA-256("inquest:asset:v1" || utf8(asset_id))      🟡 domain tag
 asset_id   = ^[A-Z0-9]([A-Z0-9-]{0,62}[A-Z0-9])?$                🟡 charset
              1..=64 bytes, no leading/trailing '-'; zod must use the same regex
```

Derivation chain (anyone can compute it from `asset_id`):

```
 asset_id ─SHA-256+tag→ asset_hash ─PDA(GATE)→ asset_pda ─PDA(SAS, cred, schema)→ attestation
```

Rules:
- Seeds are `#[constant]` in `constants.rs` and exported in the IDL; TS reads them from there.
- Versioning: the asset-address scheme is versioned by the domain tag (`:v1`); `Config` by its `version` field. Seeds never change after freeze.
- SAS never checks the nonce. **The only asset binding is the gate re-deriving the address.**
- The gate program ID is part of every attestation address.

## 4. SAS schema `inquest-asset` v1 🟡 (name without `-v1`; SAS versions it)

Layout type codes: `[0,0,2,3,8,13,13,12,12,12,12]`

Schema description (part of the immutable CreateSchema bytes; TS and Rust must use it verbatim):
`INQUEST verified asset: verdict, NAV, evidence root, input and code hashes`

```
 off  size   field             type    rule
 0    1      overall           U8      1 PASS · 2 FAIL · 3 REVIEW (only PASS published)
 1    1      tier              U8      1 strongest … 4 weakest
 2    4      checks_bitmap     U32     bit n-1 = Cn verified (bit 7 = C08, see note)
 6    8      nav_total_minor   U64     integer minor units
 14   8      as_of             I64     unix seconds
 22   4+32   evidence_root     VecU8   length MUST be 32 (SAS does not enforce)
 58   4+32   inputs_hash       VecU8   length MUST be 32 (SAS does not enforce)
 94   4+n    asset_id          String  UTF-8, charset rule
 …    4+n    code_hash         String  git commit (40 hex)
 …    4+n    nav_currency      String  ISO 4217
 …    4+n    method_version    String  e.g. nav-v0.1
```

Encoding: little-endian, `u32` length prefixes, no padding, no trailing bytes. Fixture `data` = 177 bytes.

**`checks_bitmap` bit 7 = C08** (PDF signatures, PAdES). The bit exists and is set only when C08 is verified, but
C08 is not a required check: the gate's default `required_bitmap` stays **127** (C01–C07), so unsigned assets
still pass. Integrators who want issuer signatures can require bit 7 (`required_bitmap` = 255). A *failed*
C08 already makes the report FAIL, and FAIL is never published. No layout change.

## 5. SAS Attestation account (owner = SAS)

```
 off     size  field
 0       1     discriminator = 2
 1       32    nonce (= asset_pda)
 33      32    credential
 65      32    schema
 97      4     data_len (u32)
 101     N     data (§4)
 101+N   32    signer
 133+N   8     expiry (i64)    ← not fixed: read data_len first
 141+N   32    token_account   (zeros = not tokenized)
 total = 173 + N               fixture: 350 bytes
```

## 6. Gate `Config` (PDA `["config"]`)

```
 8   Anchor discriminator
 1   version            = 1
 1   bump
 32  admin
 32  credential
 32  schema
 32  expected_signer
 1   max_tier           1..=4
 4   required_bitmap
 8   max_age_secs       > 0
 1   enclave_mode       0 off · 1 EnclaveRecord required · 2 reserved (SCC)   §15
 48  enclave_measurement  required record measurement when mode = 1          §15
 15  reserved           Level 2: second credential + signer
 = 215 bytes  (enclave_mode at byte 151, enclave_measurement 152..200, reserved 200..215;
               these 64 bytes were `reserved: [u8; 64]` and are zero after init_config)
```

## 7. Instructions (implemented in step 2)

| Instruction | Accounts | Args | Notes |
|---|---|---|---|
| `init_config` | admin (signer, payer), config (init), program (= gate), program_data (gate ProgramData), system | credential, schema, expected_signer, max_tier, required_bitmap, max_age_secs | **only the gate's upgrade authority**; otherwise → `Unauthorized`. Twice → "already in use" |
| `update_config` | admin (signer), config (mut, `has_one = admin`) | same fields | non-admin → `Unauthorized` |
| `require_verified` | config, attestation (unchecked, read-only) | `asset_id: String` | no signer, no writes, CPI-able; the transaction fee payer is the caller (the integrating app; `CALLER_KEYPAIR` in the demo CLI) |

`require_verified` checks, in order (the first failing check's error wins):

```
 0  asset_id passes charset rule ─────────────────────────✘→ InvalidAssetId
 1  attestation exists, owner == SAS, disc == 2 ──────────✘→ AttestationMissing
    (checked by the gate itself, before the parser runs)
 2  address == PDA(SAS, cred, schema, PDA(GATE, asset)) ──✘→ WrongAddress
 3  header parses (§5) ───────────────────────────────────✘→ MalformedAttestation
    credential, schema == config; signer == expected ─────✘→ UntrustedIssuer
 4  data parses strictly (§4) ────────────────────────────✘→ MalformedAttestation
 5  expiry != 0 && now <= expiry ─────────────────────────✘→ Expired
    now - as_of <= max_age_secs
      && as_of <= now + MAX_FUTURE_SKEW_SECS (300) ───────✘→ Stale
 6  data.asset_id == asset_id ────────────────────────────✘→ AssetMismatch
 7  overall == PASS, 1 <= tier <= max_tier,
    bitmap & required == required ────────────────────────✘→ ChecksNotPassed
 ✔  emit Verified
```

`init_config` is restricted to the program's upgrade authority, so nobody can front-run the deployer and own the singleton Config:
- `program` must be the gate itself (else Anchor `InvalidProgramId`, 3008) and `program_data` its ProgramData account, PDA(`BPFLoaderUpgradeab1e11111111111111111111111`, [gate id]) (another program's ProgramData → `Unauthorized`; not a ProgramData account → Anchor 3007/3013).
- `program_data.upgrade_authority_address` must be `Some(admin)`; a different signer, or a gate deployed `--final` (no authority), → `Unauthorized` (6007). The signer becomes `Config.admin`.
- So the gate must be deployed **upgradeable** (no `--final`) by the key that then runs init_config (or the authority transferred to it first). `update_config` and the enclave instructions keep `has_one = admin` and do not look at the upgrade authority.

Notes for integrators:
- **A foreign credential or schema fails as `WrongAddress`, not `UntrustedIssuer`.** A real SAS attestation under another credential lives at a different address, so check 2 rejects it first. `UntrustedIssuer` is reached in practice by a signer that is not `expected_signer` (credential/schema comparison is defence in depth).
- Check 6 is required: SAS accepts an attestation at asset A's address whose `data.asset_id` names asset B; only check 6 binds the content.
- The parser does not range-check `overall`, `tier` or string contents beyond §4's MUST rules; check 7 rejects any non-PASS verdict and any tier outside `1..=max_tier`.

## 8. Errors (append-only; Anchor codes from 6000)

| Code | Name |
|---|---|
| 6000 | AttestationMissing |
| 6001 | WrongAddress |
| 6002 | UntrustedIssuer |
| 6003 | Expired |
| 6004 | Stale |
| 6005 | AssetMismatch |
| 6006 | ChecksNotPassed |
| 6007 | Unauthorized |
| 6008 | MalformedAttestation |
| 6009 | InvalidAssetId |
| 6010 | InvalidConfig |
| 6011 | QuorumMismatch (reserved, Level 2) |
| 6012 | EnclaveNotRegistered (§15) |
| 6013 | EnclaveMeasurementMismatch (§15) |
| 6014 | EnclaveExpired (§15) |
| 6015 | InvalidEnclave (§15) |

## 9. Event `Verified` (append-only)

`asset_hash [u8;32], attestation Pubkey, tier u8, checks_bitmap u32, nav_total_minor u64, nav_currency String, as_of i64, expiry i64, evidence_root [u8;32], inputs_hash [u8;32]`

## 10. Publisher reconcile

```
 report PASS   + no attestation → CreateAttestation
 report PASS   + attestation    → CloseAttestation + CreateAttestation in ONE tx
 FAIL / REVIEW + attestation    → CloseAttestation (revoke)
 FAIL / REVIEW + none           → no-op
```

- `expiry = expires_at` from the report; never 0.
- Refuses unknown `schema_version`; never attests from caller input.

SAS instruction encoding (1-byte tag, then args):

| Ix | Tag | Accounts (in order) | Args |
|---|---|---|---|
| CreateCredential | 0 | payer(s,w), credential(w), authority(s), system | name: u32-len bytes, signers: u32 count + 32·n |
| CreateSchema | 1 | payer(s,w), authority(s), credential, schema(w), system | name, description, layout (u32-len), field_names (u32 count + u32-len strings) |
| CreateAttestation | 6 | payer(s,w), signer(s), credential, schema, attestation(w), system | nonce 32, data (u32-len), expiry i64 |
| CloseAttestation | 7 | payer(s,w), signer(s), credential, attestation(w), event_authority, system, SAS program | — |

## 11. Verified behaviour (tests in `sas_contract.rs`)

| # | Fact | Test |
|---|---|---|
| 1 | Our derivations + layout are accepted by SAS; bytes == documented layout | `create_matches_layout_parser_and_fixture` |
| 2 | Close + create at the same address works in one tx | `refresh_close_then_create_in_one_transaction` |
| 3 | Re-create after close works across txs | `refresh_close_then_create_in_separate_transactions` |
| 4 | Close deletes the account and refunds rent to payer | `revoke_removes_account_and_refunds_rent` |
| 5 | SAS rejects past expiry at creation (only then) | `sas_rejects_expiry_in_the_past_at_creation` |
| 6 | SAS rejects a non-authorized signer | `sas_rejects_unauthorized_signer` |
| 7 | SAS rejects an address that doesn't match the nonce | `sas_rejects_address_for_a_different_nonce` |
| 8 | SAS accepts a 31-byte VecU8; our parser rejects it | `sas_accepts_short_hash_but_parser_rejects_it` |
| 9 | SAS rejects trailing bytes vs layout | `sas_rejects_data_that_breaks_the_schema_layout` |

Plan risk 3 (re-create after close) is **retired**; no versioned nonce needed.

## 12. Shared fixture `fixtures/vectors/attestation.json`

Contains: program IDs, test keys (pubkeys only, fixed seeds), schema, full derivation chain (`asset_hash_hex`, `asset_pda`, `credential`, `schema`, `attestation`), field values, `data_hex`, `account_hex`.

- **TS encoder test:** `encode(fields) == data_hex`; derive every address in `derivation` from `asset_id` + `keys.admin`.
- **Rust:** regenerated and compared by `sas_contract.rs`. Regenerate: `INQUEST_WRITE_FIXTURE=1 cargo test -p inquest-gate --test sas_contract`.
- `nav_total_minor` is a string in JSON (u64 > 2^53); use `BigInt` in TS.

## 13. Open for freeze 🟡

1. ✅ Decided: domain-tagged `asset_hash` everywhere. `packages/core` `assetHash` is the single implementation; the report field equals the on-chain seed.
2. Schema name `inquest-asset` (SAS version 1) instead of `inquest-asset-v1`.
3. `asset_id` charset `^[A-Z0-9]([A-Z0-9-]{0,62}[A-Z0-9])?$` enforced in the zod schema too.
4. **Tier of a clean PASS is 4**, because C01 (transit integrity) is T4 and tier = weakest required check. Either set `max_tier = 4` for the demo or exclude C01 from the tier calculation. Plan example shows `tier: 2`, which can't occur with the current check table.
5. `expected_signer` in Config (new vs plan).
6. Report timestamps (`as_of`, `expires_at`) as integer unix seconds, and `nav.total_minor` as a decimal string, in `inquest-report-v1` (the publisher currently also accepts strict ISO UTC and safe integers).

## 14. Changelog (pre-freeze)

- Reject `tier = 0` (check 7 now requires `1 <= tier`).
- Reject `as_of` more than `MAX_FUTURE_SKEW_SECS` (300 s) in the future, as `Stale`.
- `asset_id` may not start or end with `-`.
- Check order and the foreign-credential → `WrongAddress` behaviour documented in §7.
- Schema description string pinned in §4.
- `init_config` takes `program` + `program_data` and only accepts the upgrade authority (front-running fix; IDL changed, no new error).

## 15. Enclave mode (trust ladder Level 3)

Makes the attestation signer a key generated inside a TEE (AMD SEV-SNP, AWS Nitro, …) instead of an operator key. Solana cannot cheaply verify the hardware's P-384 attestation on-chain, so:

- **Off-chain (anyone):** verify the hardware attestation document — vendor certificate chain, the enclave public key bound in the report, and the launch measurement. Its SHA-256 is `doc_hash`.
- **On-chain (gate):** enforces that the attestation signer has an admin-registered `EnclaveRecord`, that its measurement equals the one the policy trusts, and that it has not expired.

Trust statement: with mode 1 the gate guarantees *registration + measurement + expiry*. It does **not** prove the hardware attestation; that rests on the admin having verified the document whose hash is `doc_hash`, which anyone can re-check.

### Account `EnclaveRecord` (PDA `["enclave", pubkey]`, seed `ENCLAVE_SEED`)

```
 8   Anchor discriminator
 1   version        = 1 (ENCLAVE_RECORD_VERSION)
 1   bump           canonical
 32  pubkey         enclave signing key (= attestation signer)
 1   platform       1 AMD SEV-SNP · 2 AWS Nitro · 3 GCP · 5 Intel TDX
 48  measurement    SHA-384 launch digest / PCR0, not all-zero
 32  doc_hash       SHA-256 of the hardware attestation document
 8   registered_at  unix seconds (clock at registration)
 8   expires_at     unix seconds; rejected from this instant on
 = 139 bytes
```

Field meanings mirror Solana Confidential Compute `AttestedSignerAccountV2` (`signer_pubkey`, `enclave_type`, `measurement` 48, `expires_unix_timestamp`).

### Instructions (admin only: `has_one = admin` → `Unauthorized`)

| Instruction | Accounts | Args | Notes |
|---|---|---|---|
| `register_enclave` | admin (signer, payer), config, enclave (init), system | pubkey, platform, measurement [u8;48], doc_hash [u8;32], expires_at i64 | platform ∉ {1,2,3,5}, zero measurement, or expires_at ≤ now → `InvalidEnclave`; twice → "already in use"; emits `EnclaveRegistered` |
| `revoke_enclave` | admin (signer, mut), config, enclave (mut, closed to admin) | pubkey | rent refunded to admin |
| `set_enclave_policy` | admin (signer), config (mut) | mode u8, measurement [u8;48] | mode ∉ {0,1}, or mode 1 with zero measurement → `InvalidEnclave` |

`init_config` / `update_config` are unchanged: init leaves mode 0 and a zero measurement; update does not touch either.

### `require_verified` check 3b

Same named accounts and args. When `config.enclave_mode == 1` the caller passes the signer's record as `remaining_accounts[0]` (CPI callers must forward it). Check 3b runs after check 3 (issuer) and before check 4:

```
 3b remaining_accounts[0] present, owner == gate,
    EnclaveRecord discriminator, address == PDA(GATE, ["enclave", signer]) ─✘→ EnclaveNotRegistered
    record.measurement == config.enclave_measurement ─────────────────────────✘→ EnclaveMeasurementMismatch
    now < record.expires_at ──────────────────────────────────────────────────✘→ EnclaveExpired
```

A revoked record is closed, so it fails as `EnclaveNotRegistered`. With mode 0, remaining accounts are ignored and behaviour is unchanged. For the signer check to be meaningful, `expected_signer` must also be the enclave key and the key must be an authorized signer of the SAS credential.

Errors 6012–6015 (§8). Event (append-only):

`EnclaveRegistered { pubkey Pubkey, platform u8, measurement [u8;48], doc_hash [u8;32], expires_at i64 }`

Measured cost (LiteSVM, `enclave_matrix.rs`): `require_verified` 8 697 CU in mode 0, 10 999 CU in mode 1.

### Migration to Solana Confidential Compute

Mode 2 (reserved; `set_enclave_policy` rejects it today) will read SCC's `AttestedSignerAccountV2` (154 bytes: disc 8 · signer_pubkey 32 · enclave_type 1 · measurement 48 · chip_id_hash 32 · tcb_version 8 · registered_slot 8 · expires_slot 8 · bump 1 · expires_unix_timestamp 8) as `remaining_accounts[0]` instead of a gate `EnclaveRecord`: owner == SCC program, address == SCC's PDA for the signer, same measurement and expiry checks, same errors. SCC verifies the hardware attestation itself, so `doc_hash` and admin registration drop out.
