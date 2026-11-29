# Replay

Anyone holding the documents and the issuer's `pack_secret` can re-run the pipeline and compare the result
with the attestation: `inputs_hash`, `evidence_root`, `overall`, `tier`, `nav_total_minor`, plus `asset_id`
and `code_hash`. The pipeline is deterministic: same pack, same `pack_secret`, same `code_hash` give a
byte-identical report.

`FIXTURE_SECRET` is the report fixtures' public `pack_secret`, documented in
[evidence-api.md](evidence-api.md#fixtures-for-your-tests) (32 bytes of `0x07`, as 64 hex characters).

```sh
pnpm inquest replay --pack fixtures/packs/clean \
  --secret "$FIXTURE_SECRET" \
  --asset INQ-IN-2026-0001 --source local --report fixtures/report_pass.json
```

A collectible pack replays the same way:

```sh
pnpm inquest replay --pack fixtures/collectibles/cindermaw/clean \
  --secret "$FIXTURE_SECRET" \
  --asset INQ-CL-2026-0001 --source local --report fixtures/report_collectible_pass.json
```

- Exit code `0`: every field matches. `1`: at least one mismatch. `2`: couldn't replay (bad arguments,
  missing file, or source unavailable).
- `code_hash` is compared with your local `HEAD`. If they differ, replay prints the `git checkout` command
  to run; it never checks anything out itself. Uncommitted changes to report code count as a mismatch.
- `--source local --report <file>` compares against a report JSON. The default source, `devnet`, reads the
  SAS attestation from Solana: set `RPC_URL` (optional `RPC_URL_FALLBACK`), `SAS_CREDENTIAL` and
  `SAS_SCHEMA`. It derives the address from `--asset` exactly as the gate does, checks the SAS owner,
  credential and schema, and exits `2` if the attestation is missing or revoked. Mainnet RPCs are refused.
- `--json` gives machine-readable output.

`fixtures/report_pass.json` was generated at commit `d82c493`, the collectible report fixtures at
`c56ff75`. Run the command at that commit and every field matches; at a later commit only `code_hash`
differs.

In the web demo, the Auditor's **Replay pack** does the same on the server and shows the attested and
replayed values side by side.
