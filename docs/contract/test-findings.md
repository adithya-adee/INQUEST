# On-chain contract v1: adversarial test findings

Scope: `programs/gate/src/attestation.rs` and `constants.rs` (frozen), tested against
`docs/contract/onchain-v1.md` §3 to §5 and §7. Tests:
`programs/gate/tests/parser_hardening.rs` (18 tests) and
`programs/gate/tests/derivation_hardening.rs` (13 tests, 4 of them run the real SAS binary in LiteSVM).

## Summary

- **No bugs found.** No case where the code disagrees with the spec. No ignored tests.
- **No panics** across about 50k random or structured garbage buffers, every truncation,
  every single-byte mutation of the fixture (350 × 255), and length prefixes up to `u32::MAX`.
- **The encoding is canonical.** Every buffer the parser accepts re-encodes to exactly the same bytes,
  so different bytes never decode to the same fields. Every test checks this.
- There are 5 spec ambiguities. Items 1 and 2 matter for the step-2 gate instructions.

## Spec ambiguities and gaps

1. **The §4 value rules are not enforced by the parser, and tier 0 passes check 7.**
   §4 gives rules for several fields:
   - `overall` must be 1, 2 or 3.
   - `tier` must be 1 to 4.
   - `code_hash` must be 40 hex characters.
   - `nav_currency` must be an ISO 4217 code.

   §7 step 4 says "bytes parse strictly (§4, §5)". The parser enforces only the MUST rules: 32-byte hashes,
   UTF-8 and the asset_id charset. The following data parses as `Ok`:
   - `overall = 0, tier = 0`
   - `overall = 255, tier = 255`
   - `code_hash = "not-a-commit"`
   - `nav_currency = ""`

   `overall` is safe because check 7 requires `== PASS`. `tier = 0` is not safe: it satisfies
   `tier <= max_tier`, so it would pass as "stronger than strongest". Only the trusted publisher can
   produce such an attestation, which limits the damage.

   **Recommendation:** check 7 should require `1 <= tier <= max_tier`, or the spec should say that
   the value rules are publisher-side only. The current parser behaviour is pinned by
   `spec_gap_parser_does_not_range_check_values`.

2. **Which error a bad discriminator returns.** §7 step 1 maps "disc == 2" to `AttestationMissing`.
   `parse_attestation` also checks the discriminator, but returns `MalformedAttestation`. The gate
   must check owner and discriminator itself before it calls the parser. Otherwise a wrong
   discriminator surfaces as 6008 instead of 6000.

3. **Order of checks 3 and 4.** Check 3 (issuer/schema/signer) needs header fields that are only
   available after `parse_attestation`. That function already applies the strict §5 length rule
   (no trailing bytes). So a structurally broken account fails with `MalformedAttestation` during
   check 3, before `UntrustedIssuer` can be raised. Suggested reading: check 3 = `parse_attestation` + compare,
   check 4 = `parse_inquest_data`. The spec should say which error wins when both apply.

4. **The asset binding has two parts, not one.** §3 says "the only asset binding is the gate
   re-deriving the address". That binds the account to the requested asset. It does not bind the
   account's *content*: SAS accepts an attestation at asset A's address whose `data.asset_id` is B
   (`sas_does_not_bind_data_asset_id_to_nonce`). Check 6 (`AssetMismatch`) is therefore load-bearing
   and must not be optimised away.

5. **The asset_id charset allows hyphen-only and edge-hyphen IDs.** `^[A-Z0-9-]{1,64}$` accepts `-`,
   `---` and `-A-`, and the code matches. This is fine if it is intended. The zod schema must use the
   identical regex, with length counted in bytes (which equals chars for this ASCII set).

## Verified against the spec (no disagreement)

- **§4 data layout:**
  - Random round trip holds for 5000 field sets: extreme u64/i64/u32 values, asset_ids of 1 to 64
    characters, and strings that are empty, multi-byte, contain NUL or BOM, or run past 255 bytes.
  - The fixture `data_hex` and `account_hex` decode to the fixture `fields`.
- **Rejections:**
  - Every strict prefix and 1 to 8 trailing bytes are rejected, at both the data and account layers,
    for 62 field sets plus the fixture.
  - Hash lengths 0, 1, 31, 33, 64 and 300 are rejected, whether the encoding is well-formed or the
    prefix is overwritten.
  - Every length prefix overwritten with 0, 1, 31, 33, ±1, remaining, remaining+1, 2^31,
    `u32::MAX - 3` or `u32::MAX` is rejected.
  - Account `data_len` attacks, including `u32::MAX` on a 101-byte header, are rejected.
- **UTF-8:** invalid UTF-8 is rejected in all four string fields at three positions. Tested forms:
  overlong encodings, surrogates, values above U+10FFFF, 5-byte forms, truncated sequences and lone
  continuation bytes.
- **asset_id:**
  - Exhaustive over all 256 single bytes and every code point from U+0080 to U+2FFFF.
  - Lookalikes are rejected: fullwidth, Cyrillic, Greek, Unicode hyphens and dashes, Kelvin sign,
    combining marks, ZWSP and BOM.
  - Lengths 64 and 65 sit on the boundary in bytes.
- **§5 account layout:** only discriminator 2 is accepted, with all 255 others rejected as
  `MalformedAttestation` (6008). `N = 0` and arbitrary data parse at the account layer.
- **§3 derivations:**
  - The fixture chain matches (asset_hash, asset_pda, credential, schema, attestation), and so do the
    fixture account bytes.
  - Seeds and program IDs were re-typed from the spec text and match `constants.rs`.
  - The full chain equals a re-implementation of the spec formula for 300 random inputs.
  - Returned bumps are canonical.
- **asset_hash:**
  - It differs from SHA-256 of the bare ID, from v0, v2 and uppercase tags, from a tag with an extra
    `:`, and from tag-appended input.
  - There are no collisions over 10k distinct IDs, including near-identical ones, and it is stable.
- **Address sensitivity:** the address changes with credential, schema or asset_id, with
  credential/schema swapped, and with one-bit flips. The asset PDA depends on the gate program ID
  and on the exact seed spelling.
- **Real SAS:**
  - An account at A's address is never A's re-derivation for B (54 B's, including near-identical
    IDs), and nothing exists at B's address.
  - SAS rejects all of these addresses for a given nonce: a random address, the nonce itself,
    credential/schema swapped, derived under the gate program, another credential, another schema,
    the raw asset_hash used as nonce, a wrong seed, and a **non-canonical bump**.
  - SAS rejects B's nonce at A's address.
  - A second create at an occupied address fails and leaves the bytes unchanged.

## Not tested

- The gate instructions (`require_verified` and the others) are not in this worktree. Items 1 to 3
  are written for whoever implements them.
- Parity with the TypeScript encoder is covered only through the shared fixture.
- Mutation testing of these tests against deliberately broken parser variants was not run. It would
  have needed temporary edits to frozen code.
- 32-bit host targets. The arithmetic in `read_vec` (`off + 4`, `start + len`) is bounded by the
  buffer length after the checked `take`, so it was reviewed as overflow-free.

## Resolution (pre-freeze fixes)

| Finding | Resolution |
|---|---|
| 1. Tier 0 passes the gate | Fixed: check 7 requires `1 <= tier` (`fix_tier_zero_fails_checks`) |
| 2. Bad discriminator error code | Gate checks owner + discriminator itself before parsing → `AttestationMissing` (case 4b) |
| 3. Order of checks 3 and 4 | Documented in onchain-v1.md §7 (header parse → issuer → data parse) |
| 4. Check 6 is load-bearing | Kept and documented in §7 notes |
| 5. Hyphen-only ids | Fixed: `^[A-Z0-9]([A-Z0-9-]{0,62}[A-Z0-9])?$` (`fix_asset_id_with_edge_hyphen_is_invalid`) |
| (gate) future `as_of` | Fixed: `as_of <= now + 300` else `Stale` (`fix_future_as_of_beyond_skew_is_stale`) |
