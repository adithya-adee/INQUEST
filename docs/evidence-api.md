# Evidence API: reference for the Solana layer

Owner: Engineer A. Audience: Engineer B (publisher, demo CLI, proof verifier).
Contract: `inquest-report-v1`, **freeze v2** (see [Contract changes](#contract-changes-since-plan-v32)).
Source of truth for every type: `packages/core/src/schema.ts` (zod). JSON Schema: `fixtures/report.schema.json`.

All examples below are real responses captured from the service, not hand-written.

## Running it

```sh
cp .env.example .env            # set API_KEY, PACK_SECRET_KEY
export INQUEST_CODE_HASH=$(git rev-parse HEAD)
pnpm --filter @inquest/evidence-api start     # listens on EVIDENCE_API_URL's port (default 8000)
```

The service **refuses to start** if `INQUEST_CODE_HASH` is missing, isn't `HEAD`, or the report-producing
code (`evidence-api/`, `packages/core/`, root package/lock/tsconfig files) has uncommitted changes.
`INQUEST_ALLOW_DIRTY=1` relaxes only the last check, for local dev, with a loud warning. Never use it for
the demo, publishing or replay.

## Endpoints

| Method | Path | Auth | Success | Errors |
|---|---|---|---|---|
| `GET` | `/health` | none | 200 | |
| `POST` | `/packs` | none | 201 | 413, 415, 422 |
| `POST` | `/packs/{pack_id}/run` | none | 200 | 404 |
| `GET` | `/packs/{pack_id}/report` | API key | 200 | 401, 404, 409 |
| `GET` | `/packs/{pack_id}/proof/{record_id}` | API key | 200 | 401, 404, 409 |

**API key:** send either `x-api-key: <API_KEY>` or `Authorization: Bearer <API_KEY>`. The key is checked
before anything else, so an unknown pack without a key gets 401, not 404.

**Errors** always have this shape:

```json
{"error":"<code>","message":"<human readable>"}
```

| Status | `error` | When |
|---|---|---|
| 401 | `unauthorized` | API key missing or wrong (`/report`, `/proof` only) |
| 404 | `not_found` | unknown or malformed `pack_id`, or unknown `record_id` |
| 409 | `not_run` | `/report` or `/proof` before `POST /packs/{id}/run` |
| 409 | `stale_report` | `/proof` when the stored report no longer matches the pack (run again) |
| 413 | `payload_too_large` | an uploaded file is over 10 MiB (`MAX_FILE_BYTES`) |
| 415 | `unsupported_media_type` | `POST /packs` body is not `multipart/form-data` |
| 422 | `invalid_manifest` | missing/invalid manifest, duplicate names, or a file not listed in the manifest |
| 500 | `internal` | anything else (logged) |

`pack_id` is always `pk_` followed by 32 lowercase hex characters.

### `GET /health`

```sh
curl -s localhost:8000/health
```
```json
{"status":"ok","code_hash":"bd8e8f51fe1ec51689120973243395cb18ca53bf"}
```

### `POST /packs`

Multipart form. One part named `manifest` (a text field or a file) holding the manifest JSON, plus one
file part per document whose **filename** equals the manifest entry's `name`. The field name of the
document parts doesn't matter.

```sh
P=fixtures/packs/clean
curl -s localhost:8000/packs \
  -F "manifest=<$P/manifest.json" \
  -F files=@$P/title.pdf -F files=@$P/appraisal.pdf -F files=@$P/insurance.pdf \
  -F files=@$P/liabilities.pdf -F files=@$P/unit_register.pdf
```
```json
{"pack_id":"pk_5b8655b9198690bc640c123bd8d66f40","asset_id":"INQ-IN-2026-0001",
 "pack_secret":"47e6bece366886bb6ddbc5560779083572699e5a89c1b605e6f574edf5b5c652",
 "files_received":["appraisal.pdf","insurance.pdf","liabilities.pdf","title.pdf","unit_register.pdf"],
 "note":"pack_secret is shown once. Keep it: with the documents it lets anyone replay this pack."}
```

- `pack_secret` (32 bytes, hex) is returned **only here**. The server stores it encrypted (AES-256-GCM
  under `PACK_SECRET_KEY`) and never returns it again.
- A file listed in the manifest but not uploaded is accepted; C01 then fails with "Files not received".
- Example 422: `{"error":"invalid_manifest","message":"fx_rate_e8: Too small: expected number to be >0"}`

Manifest shape:

```json
{"asset_id":"INQ-IN-2026-0001","asset_type":"real_estate","currency":"INR",
 "as_of":1795824000,"fx_rate_e8":100000000,
 "declared":{"owner":"Shakti Holdings Pvt Ltd","liabilities_minor":250000000,"units":1000},
 "files":[{"name":"title.pdf","doc_type":"title","sha256":"f74c9a71..."}, "..."]}
```

### `POST /packs/{pack_id}/run`

Runs extraction, checks C01–C08 for the manifest's `asset_type` (see [Checks](#checks)), NAV and the Merkle tree, stores the report and returns it.
**Idempotent:** the same pack (same secret, same `code_hash`) gives byte-identical output every time.

```sh
curl -s -X POST localhost:8000/packs/pk_5b8655b9198690bc640c123bd8d66f40/run
```

The response body is the report; see [The report](#the-report).

### `GET /packs/{pack_id}/report`

The publisher's only input. Returns the stored report, byte-identical to what `/run` returned.

```sh
curl -s -H "x-api-key: $API_KEY" localhost:8000/packs/pk_5b8655b9198690bc640c123bd8d66f40/report
```

Example 409 before a run:
`{"error":"not_run","message":"pack pk_a56b... has not been run; POST /packs/pk_a56b.../run first"}`

### `GET /packs/{pack_id}/proof/{record_id}`

Record, salt and sibling path to `evidence_root`. URL-encode the record ID (`C:C02` becomes `C%3AC02`).

Record IDs: `F:<file name>` (one per file), `C:C01` … `C:C07` (and `C:C08` when it is in the report), and `N:appraised_value_minor`,
`N:liabilities_minor`, `N:units`. The same IDs for every asset type.

```sh
curl -s -H "x-api-key: $API_KEY" localhost:8000/packs/pk_5b8655b9198690bc640c123bd8d66f40/proof/C%3AC02
```
```json
{"pack_id":"pk_5b8655b9198690bc640c123bd8d66f40","record_id":"C:C02",
 "record":{"record_id":"C:C02","status":"verified","tier":3,"detail":"Owner matches on declared, title, appraisal, insurance"},
 "salt":"122ab812f868c5d478cebf901d2acf67b94ad37598eeb5cd4ec6b4322e276a1b",
 "leaf":"de08ed47097b2914ae9e5657e780f0e7193ba4d74ab488d8a9071acf69fd13d2",
 "path":[{"sibling":"1f4426196e5a79c5f8c21fa46c7d205f7bd49865525d34cd1d781cb005ed9440","side":"left"},
         {"sibling":"c7640d1552c959f92e2a5d0107dd1ab9071e97dd562365ec512315daf8508e65","side":"right"},
         {"sibling":"37ea666b5adde76191df4973184ce747235e2b5072e1787c435c578a4713534c","side":"right"},
         {"sibling":"bc6caaa79983a0caeb6ba09ce616256227b326897df455026922d6543ff6b736","side":"right"}],
 "root":"1a52602b2a9a0c64825c4d9fabd8a330b62666f54f6ae35b04efc879625997f2"}
```

To verify (plan §3.5; same algorithm as `verifyProof` in `packages/core/src/merkle.ts` and the vectors in
`fixtures/vectors/merkle.json`):

```
h = SHA256(0x00 || salt || canonical(record))       // must equal "leaf"
for step in path:
  h = step.side == "left" ? SHA256(0x01 || sibling || h) : SHA256(0x01 || h || sibling)
h == evidence_root (from the attestation, not from this response)
```

`canonical` is RFC 8785 JSON (npm `canonicalize`), UTF-8. Records contain no floats.

## The report

Captured from `/run` on the clean pack (the same values as `fixtures/report_pass.json`, apart from
`pack_id`, `evidence_root` and `code_hash`):

```json
{
  "schema_version": "inquest-report-v1",
  "asset_id": "INQ-IN-2026-0001",
  "asset_hash": "f171c6e8814c82f413cbcfa78d319043a5f33b3fa1f99d409c4f114edd258c2e",
  "pack_id": "pk_5b8655b9198690bc640c123bd8d66f40",
  "overall": "PASS",
  "tier": 3,
  "checks_bitmap": 127,
  "checks": [
    {"id":"C01","name":"transit_integrity","status":"verified","tier":4,"required":true,"detail":"All 5 files match manifest hashes; no duplicates"},
    {"id":"C02","name":"owner_match","status":"verified","tier":3,"required":true,"detail":"Owner matches on declared, title, appraisal, insurance"},
    "... C03-C07 ..."
  ],
  "nav": {"currency":"INR","total_minor":1250000000,"units":1000,"per_unit_minor":1250000,"remainder_minor":0,"fx_rate_e8":100000000},
  "as_of": 1795824000,
  "expires_at": 1803600000,
  "method_version": "nav-v0.1",
  "evidence_root": "1a52602b2a9a0c64825c4d9fabd8a330b62666f54f6ae35b04efc879625997f2",
  "inputs_hash": "2478490b12997e310c221f740b25fc3ad6f1aff600941eb82e0ac169131fcadc",
  "code_hash": "d82c49355acf2c8b64952f81c84b3e73b29ccec4",
  "unresolved": []
}
```

### Fields the publisher must read

Map to the SAS schema `inquest-asset-v1` (plan §3.7):

| # | SAS field | Type | Report field | Notes |
|---|---|---|---|---|
| 1 | `overall` | u8 | `overall` | `PASS`=1, `FAIL`=2, `REVIEW`=3. Only PASS is ever published (reconcile, §3.8). |
| 2 | `tier` | u8 | `tier` | 1 strongest .. 4 weakest. Excludes C01 (freeze v2). |
| 3 | `checks_bitmap` | u32 | `checks_bitmap` | bit (n-1) set = Cn verified. All of C01–C07 = 127; plus C08 (bit 7) = 255. |
| 4 | `nav_total_minor` | u64 | `nav.total_minor` | **Can be negative; see below.** Integer, minor units. |
| 5 | `as_of` | i64 | `as_of` | unix seconds |
| 6 | `evidence_root` | 32 bytes | `evidence_root` | hex in the report; decode to 32 bytes |
| 7 | `inputs_hash` | 32 bytes | `inputs_hash` | hex in the report; decode to 32 bytes |
| 8 | `asset_id` | string | `asset_id` | the gate compares it with the requested asset |
| 9 | `code_hash` | string | `code_hash` | full 40-char git commit |
| 9 | `nav_currency` | string | `nav.currency` | ISO 4217, 3 letters |
| 9 | `method_version` | string | `method_version` | `nav-v0.1` |
| | SAS expiry | | `expires_at` | `as_of` + 90 days |
| | PDA seed | | `asset_hash` | SHA-256("inquest:asset:v1" ‖ utf8 `asset_id`), hex: the gate's asset PDA seed `["asset", asset_hash]`. Recompute it; don't trust it blindly. |

Before encoding, the publisher should:

1. **Refuse an unknown `schema_version`** (anything but `inquest-report-v1`; plan §6.2).
2. Validate the report with the `Report` zod schema from `@inquest/core` (`Report.parse`).
3. **Refuse to encode a negative `nav.total_minor` into the u64 field.** NAV = appraised value − verified
   liabilities, so it is negative when liabilities exceed the appraisal, and a report can still be PASS
   with negative NAV (every check verified, the asset is simply underwater). Casting it to u64 would wrap
   to a huge positive NAV. Refuse and surface the error; don't clamp to 0 silently. Also check
   `total_minor <= 2^64 - 1` (always true today: it's a safe JS integer).
4. Not use `pack_id`. It is per-upload and is not part of the attestation (replay ignores it too).

Fields not attested on-chain: `checks` (detail lives behind the Merkle root), `nav.units`,
`nav.per_unit_minor`, `nav.remainder_minor`, `nav.fx_rate_e8`, `unresolved`.

## Checks

| ID | Name | Tier | Required | Verified when |
|---|---|---|---|---|
| C01 | `transit_integrity` | 4 | yes | every file present and matches its manifest hash; no duplicates (excluded from `tier`) |
| C02 | `owner_match` | 3 | yes | owner agrees on manifest, title, appraisal, insurance |
| C03 | `asset_id_match` | 3 | yes | survey number and asset ID agree across documents |
| C04 | `appraisal_fresh` | 3 | yes | valuation within 12 months before `as_of` |
| C05 | `insurance_valid` | 3 | yes | policy period covers `as_of` |
| C06 | `liabilities_match` | 3 | yes | statement within 0.5% of declared liabilities |
| C07 | `nav_inputs` | 3 | yes | NAV inputs present; units match the register |
| C08 | `pdf_signatures` | 1 | **no** | the issuer documents (`SIGNED_DOCS`, below) each carry a valid issuer signature (PAdES / CMS) from the trust list |

### C08: PDF digital signatures

C02–C07 only test that documents agree with each other, so a forger who edits every document consistently
passes them. A valid signature from the issuer (land registry, valuer, insurer) proves the PDF came from
them unmodified. Code: `evidence-api/src/pdfsig.ts` (verifier), `evidence-api/src/c08.ts` (the check).

For every signature dictionary (`/ByteRange [a b c d]` + `/Contents <hex>`, SubFilter
`adbe.pkcs7.detached` or `ETSI.CAdES.detached`) the verifier checks: the ByteRange covers the whole file
except exactly the `/Contents` string (any byte after the signed ranges, e.g. an incremental update, is
"modified after signing"); CMS SignedData is detached with one signer and signed attributes; `messageDigest`
equals the SHA-256/384/512 of the ranges; the signature verifies (RSA PKCS#1 v1.5 or PSS, 2048+ bits;
ECDSA P-256/P-384); the chain from the embedded certificates reaches a trusted root; every certificate on it
is valid **at the report's `as_of`** (never the wall clock); issuers are CAs; the signer has
digitalSignature or nonRepudiation keyUsage when keyUsage is present. Parsing is bounded (10 MiB file,
64 KiB CMS, 8 signatures) and never throws. Each signature must cover the whole file, so a document signed more than once
(each signature over an earlier revision) fails on its earlier signatures; countersigning is not supported yet.

| Status | When |
|---|---|
| `verified` | every `SIGNED_DOCS` document for the asset type is signed by a trusted signer, and every signature present is valid. Sets bit 7. |
| `failed` | any signature present (on any document) is invalid, untrusted, expired at `as_of`, or the file was modified after signing. **Forces `overall = FAIL`.** |
| `manual_review` | some of them are signed (all validly), some are not. Does not affect `overall`. |
| `not_checked` | none of them carries a signature. **C08 is then left out of `checks`**, so reports for unsigned packs are byte-identical to reports from before C08. |

The `detail` names each document's outcome and the signer's subject CN, e.g.
`title.pdf: valid, signer CN="Synthetic Land Registry"; ...`.

**FAIL rule.** C08 is `required: false` and never counts towards `tier` (the clean pack stays tier 3 when
signed). `overallOf` in `packages/core`: **any failed check, required or optional, forces FAIL** (a broken
issuer signature is evidence of tampering); optional checks can never block PASS by being absent,
`not_checked`, `source_unavailable` or `manual_review`.

**Documents per asset type** (`SIGNED_DOCS` in `c08.ts`): `real_estate` = title, appraisal, insurance;
`collectible` = grading_certificate, vault_receipt, vault_insurance (grader, custodian, insurer).
An asset type without an entry gets `not_checked`.

**Trust list.** The committed `fixtures/trust/roots.pem` is the only trust list the pipeline uses, so
`code_hash` covers it and the same pack + secret + code_hash still gives a byte-identical report. There is
deliberately **no env override**: changing trusted issuers means committing a new `roots.pem` (a new
`code_hash`). Today it holds the synthetic **TEST ONLY** root that signs the fixture packs; a production
deployment commits the real issuers' CAs (land registry, licensed valuers, insurers) instead. A missing or
invalid file stops the pipeline with an error (it never silently trusts nothing). Tests inject their own
list through `ingest()`'s `trust` parameter. Images that run the pipeline (the enclave) must include the file.

**Fixtures.** `fixtures/trust/` holds the synthetic PKI (made once by `pnpm --filter @inquest/evidence-api
make-test-pki`). Only the public certificates are committed. The TEST signing keys in
`fixtures/trust/test-keys/` are gitignored and never committed, so the four `signed_*` packs are committed
as built: `make-packs` keeps them when the keys are absent (CI, fresh clones) and re-signs them only when the
keys are present locally (RSA PKCS#1 v1.5 + fixed signingTime, so re-signing is byte-identical).

| Pack | C08 | overall | tier | bitmap |
|---|---|---|---|---|
| `signed_clean` | verified | PASS | 3 | 255 |
| `signed_modified_after_signing` | failed (insurance has bytes appended after signing) | FAIL | 3 | 127 |
| `signed_untrusted` | failed (appraisal signed under a CA not in the trust list) | FAIL | 3 | 127 |
| `signed_wrong_digest` | failed (appraisal carries title's signature) | FAIL | 3 | 127 |

## Contract changes since plan v3.2

All are in `packages/core/src/schema.ts` and in `fixtures/report.schema.json`:

| Change | Where | Why |
|---|---|---|
| `declared.units` in the manifest | manifest | C07 checks units against the unit register (gap 11). |
| `required: boolean` on each check | `checks[]` | `overall` and `tier` only count required checks. All of C01–C07 are `true`; C08 is `false`. Any `failed` check (required or not) forces FAIL; optional checks never block PASS. |
| `nav.remainder_minor` | `nav` | Per-unit NAV is floor division; the remainder is recorded (§3.4). |
| `inputs_hash` = manifest without `files`, files listed separately | binding | `SHA256(0x02 ‖ canonical({manifest: <manifest minus files>, files: [[name, doc_type, sha256], ...] sorted by name}))` |
| **C01 excluded from `tier`** (freeze v2) | `tier` | C01 (T4) only proves the bytes arrived intact. Counting it pinned every report at tier 4, so a gate with `max_tier < 4` would reject every asset. C01 still gates PASS/FAIL. The clean pack is now tier 3. |
| C02 also compares the declared owner | checks | Stronger than the plan (title, appraisal, insurance **and** manifest `declared.owner`). |

NAV stays in the pack's own currency; `fx_rate_e8` is validated (positive integer) and passed through
unchanged. There is no FX conversion.

## Fixtures for your tests

| File | What |
|---|---|
| `fixtures/report_pass.json` | clean pack, PASS, tier 3 |
| `fixtures/report_fail_c02.json` | tampered owner, FAIL on C02 |
| `fixtures/vectors/merkle.json` | Merkle vectors for 1, 2, 3, 5, 8 leaves (shared with your TS verifier) |
| `fixtures/report.schema.json` | JSON Schema exported from zod |
| `fixtures/report_collectible_pass.json` | collectible (card `INQ-CL-2026-0001`), clean pack, PASS, tier 3 |
| `fixtures/report_collectible_fail_c03.json` | collectible, forged slab, FAIL on C03 (bitmap 123) |
| `fixtures/packs/<variant>/` | real estate: the clean pack, 7 failing variants and 4 signed C08 variants (synthetic data) |
| `fixtures/collectibles/<card>/<variant>/` | collectibles: `cindermaw` (clean + 7 failing variants), `pebblewhisk` (clean) |
| `fixtures/report-fixtures.json` | which pack each report fixture comes from |
| `fixtures/trust/` | synthetic TEST ONLY PKI for C08: `roots.pem` (default trust list), issuer certs (signing keys are gitignored) |

All report fixtures use `pack_secret` = 32 bytes of `0x07` and `pack_id` = `pk_fixture`. The real-estate ones have
`code_hash` = `d82c49355acf2c8b64952f81c84b3e73b29ccec4` (regenerated for the domain-tagged asset_hash); the collectible ones have
`c56ff751d6d785755c6356beaaadd64b3c3a4d19` (regenerated for the domain-tagged asset_hash). `pnpm fixtures` only rewrites a report fixture that is missing or no
longer matches the pipeline at its own `code_hash`. At that commit,

```sh
pnpm inquest replay --pack fixtures/packs/clean \
  --secret 0707070707070707070707070707070707070707070707070707070707070707 \
  --asset INQ-IN-2026-0001 --source local --report fixtures/report_pass.json
```

matches on every field. Regenerate with `pnpm fixtures` (it refuses to run with uncommitted code).

## Asset types

`asset_type` in the manifest is `real_estate` or `collectible` (graded trading cards). Both use **the same seven
check slots**: same IDs `C01`–`C07`, same tiers (C01 T4, C02–C07 T3), all `required: true`, the same bitmap
(127 = all verified), the same NAV inputs and record IDs. **The report shape is unchanged.** Only the check
`name`, the `detail` text and the source documents differ. Optional C08 (PDF signatures, see [C08](#c08-pdf-digital-signatures)) applies to both; unsigned packs of either type omit it.

A manifest may only list its own asset type's documents; anything else is a 422 `invalid_manifest`
(for example `"files.0.doc_type: title is not a collectible document"`).

| Slot | Real estate | Collectible |
|---|---|---|
| C01 | `transit_integrity`: all 5 doc types present, hashes match | `transit_integrity`: all 7 doc types present, hashes match |
| C02 | `owner_match`: declared, title, appraisal, insurance | `owner_match`: declared, purchase invoice (Buyer), vault receipt (Depositor), vault insurance (Policyholder) |
| C03 | `asset_id_match`: survey number, asset ID | `certificate_match`: grading certificate number on grading certificate, vault receipt and invoice; card identity (Set, Card No) on the same three; asset ID on vault receipt and share register |
| C04 | `appraisal_fresh`: valuation within 12 months of `as_of` | `price_fresh`: price appraisal within 90 days of `as_of` |
| C05 | `insurance_valid`: policy covers `as_of` | `vault_insurance_valid`: vault policy covers `as_of` |
| C06 | `liabilities_match`: statement within 0.5% of declared | `lien_match`: lien/encumbrance statement within 0.5% of declared (declared 0 needs exactly 0) |
| C07 | `nav_inputs`: units match unit register | `share_register_match`: fractional shares match share register |

Collectible document types: `purchase_invoice`, `grading_certificate`, `vault_receipt`, `price_appraisal`,
`vault_insurance`, `lien_statement`, `share_register`. NAV = appraised value − encumbrances, in the pack's own
currency (the collectible fixtures use USD, so minor units are cents); `declared.units` is the number of
fractional shares. Asset IDs follow the gate's charset, e.g. `INQ-CL-2026-0001`.

All names in the collectible fixtures (cards, set, grading service, vault, insurer, companies) are invented.

### What changed for Engineer B

- `Manifest.asset_type`: `z.literal("real_estate")` became `z.enum(["real_estate", "collectible"])`.
- `DocType`: seven collectible document types added; `DOC_TYPES` lists them per asset type.
- **Report shape unchanged**: same fields, check IDs, tiers, required flags, bitmap, NAV fields and record IDs.
  `fixtures/report.schema.json` is byte-identical. Check `name` values differ per asset type, so match on `id`
  and the bitmap, never on `name`.
- Collectibles are priced in **USD** (`nav.currency` = `"USD"`, minor units = cents); real estate stays INR.
  Your side only stores the currency string.
- Collectible C04 (`price_fresh`) uses a **90-day** freshness window before `as_of` (real estate: 12 months).
  It only changes which reports PASS; nothing on-chain depends on it.
- New fixtures: `report_collectible_pass.json`, `report_collectible_fail_c03.json`, and packs under
  `fixtures/collectibles/`. Existing real-estate fixtures are byte-identical.
