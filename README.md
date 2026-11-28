# INQUEST

Document verification and evidence-backed NAV for real-world assets, enforced on Solana.

An evidence API turns an evidence pack (PDFs plus a manifest) into a check log, a NAV and a Merkle
evidence root. A Solana layer publishes that result as a Solana Attestation Service (SAS) attestation,
and a gate program exposes `require_verified(asset_id)`, which any Solana app can call to refuse an asset
without a valid, fresh, passing attestation.

> **Synthetic sample data.** Every evidence pack in this repository (`fixtures/`) is synthetic sample
> data. It does not describe a real asset, company or person.
>
> **Not legal, accounting or valuation advice.** INQUEST checks documents for consistency and computes a
> NAV from them. It cannot prove legal title on its own, and its output is not legal, accounting or
> valuation advice.

## Repository layout

```
packages/core/   shared: zod report contract, canonical JSON, Merkle, hashes   (Engineer A)
evidence-api/    Fastify API, checks C01-C07, NAV, replay CLI, tests            (Engineer A)
fixtures/        packs.yaml, generated packs, report fixtures, JSON Schema, vectors
docs/            evidence-api.md: API reference for the Solana layer
programs/ tests/gate/ publisher/ cli/   Solana layer                            (Engineer B)
```

## Setup

Requires **Node 22 or later** and **pnpm 9** (the version is pinned in `package.json`; `corepack enable` picks it up).
**Node 26 is the tested version**: both developers use it, and CI runs every check on Node 26 and on Node 22
(the minimum in `engines`).

```sh
corepack enable
pnpm install
pnpm hooks                 # git hooks (strips AI co-author trailers from commit messages)
cp .env.example .env       # then set API_KEY and PACK_SECRET_KEY
```

## Evidence API

```sh
export INQUEST_CODE_HASH=$(git rev-parse HEAD)
pnpm --filter @inquest/evidence-api start      # http://localhost:8000
```

| Endpoint | Auth | Does |
|---|---|---|
| `POST /packs` | none | Upload manifest + PDFs (multipart). Returns `pack_id` and `pack_secret` (shown once). |
| `POST /packs/{id}/run` | none | Checks, NAV and Merkle root. Returns the report. Idempotent. |
| `GET /packs/{id}/report` | API key | The stored report: the publisher's only input. |
| `GET /packs/{id}/proof/{record_id}` | API key | Record, salt and sibling path to the evidence root. |
| `GET /health` | none | Liveness. |

The service refuses to start without `INQUEST_CODE_HASH`, if it isn't `HEAD`, or if report-producing code
has uncommitted changes. `INQUEST_ALLOW_DIRTY=1` overrides only the last check, for local development; it
prints a warning and must never be used for the demo, publishing or replay.

Full reference with examples, status codes and the report fields the publisher reads:
**[docs/evidence-api.md](docs/evidence-api.md)**.

## Replay

Anyone holding the documents and the sponsor's `pack_secret` can re-run the pipeline and compare it with the
attestation: `inputs_hash`, `evidence_root`, `overall`, `tier`, `nav_total_minor`, plus `asset_id` and
`code_hash`.

```sh
pnpm inquest replay --pack fixtures/packs/clean \
  --secret 0707070707070707070707070707070707070707070707070707070707070707 \
  --asset INQ-IN-2026-0001 --source local --report fixtures/report_pass.json
```

- Exit code `0`: every field matches. `1`: at least one mismatch. `2`: couldn't replay (bad arguments, missing
  file, or source unavailable).
- `code_hash` is compared with your local `HEAD`. If they differ, replay prints the `git checkout` command
  to run; it never checks anything out itself. Uncommitted changes to report code count as a mismatch.
- `--source local --report <file>` compares against a report JSON. The default source, `devnet`, will read
  the attestation from Solana and is **not implemented yet** (it depends on the attestation encoding).
- `--json` gives machine-readable output.

`fixtures/report_pass.json` was generated at commit `bd8e8f5`. Run the command above at that commit and
every field matches; at a later commit only `code_hash` differs.

## Tests

```sh
pnpm typecheck
pnpm test              # unit, property, API, determinism, code_hash guard, replay
pnpm fixtures:check    # report fixtures still match the pipeline; schema and Merkle vectors valid
pnpm fixtures          # regenerate all fixtures (refuses with uncommitted report code)
```

CI (`.github/workflows/ci.yml`) runs all of the above on Node 26 and Node 22 on every push, and fails if regenerated
fixtures differ from the committed ones.

## Solana layer

<!-- PLACEHOLDER (Engineer B): gate program (init_config, update_config, require_verified), SAS
     credential and schema inquest-asset-v1, publisher reconcile rules, demo CLI, build and test commands. -->

_To be written by Engineer B._

## Program IDs and addresses (devnet)

<!-- PLACEHOLDER (Engineer B): fill in after the devnet deploy. -->

| Item | Address |
|---|---|
| Gate program | _TBD_ |
| SAS program | _TBD_ |
| SAS credential | _TBD_ |
| SAS schema `inquest-asset-v1` | _TBD_ |

## Explorer links

<!-- PLACEHOLDER (Engineer B): Solana Explorer links (devnet) for the program, a PASS attestation,
     the revoke (close) transaction, and require_verified succeeding and failing. -->

_To be added after the devnet deploy._
