# INQUEST

**Document verification and evidence-backed NAV for real-world assets, enforced on Solana.**

Off-chain is the evidence layer; Solana is the enforcement layer. A report can't stop a transaction — a program that reads the attestation can.

INQUEST turns an evidence pack (PDFs + manifest) into a check log, a NAV and a Merkle evidence root, publishes the result as a [Solana Attestation Service](https://github.com/solana-foundation/solana-attestation-service) (SAS) attestation, and exposes one on-chain instruction any Solana app can call:

```
require_verified(asset_id)
```

It refuses any asset without a valid, fresh, passing attestation. INQUEST publishes no asset or token — only a verification receipt binding the verdict and NAV to the exact documents (`inputs_hash`) and the exact code (`code_hash`) that produced them.

> ⚠️ Hackathon project (Dev3pack Global Hackathon, Solana). **Devnet only. Synthetic sample data. Not legal, accounting or valuation advice.**

## Architecture

```
Sponsor ──POST /packs──▶ Evidence API (A) ──▶ Report (frozen contract)
                          ingest → extract → checks C01–C07 → NAV → Merkle
                                                     │ GET /report (API key)
                                                     ▼
                                            Publisher (B) ──create / close──▶ SAS attestation
                                                                                   ▲ reads + verifies
                              Demo CLI (an app) ──require_verified tx──▶ Gate program (B)
Auditor ──GET /proof──▶ one-leaf check        inquest replay ──▶ re-run + compare with attestation
```

| Component | Path | Owner |
|---|---|---|
| Shared core (zod schemas, canonical JSON, Merkle, hashes, encoder) | `packages/core/` | A |
| Evidence + NAV service, replay CLI | `evidence-api/` | A |
| Packs, report fixtures, JSON Schema, test vectors | `fixtures/` | A |
| Gate program (`init_config`, `update_config`, `require_verified`) | `programs/gate/` | B |
| Gate tests (localnet, SAS cloned) | `tests/gate/` | B |
| Publisher, reconcile, proof verifier | `publisher/` | B |
| Demo CLI | `cli/` | B |
| `setup-sas.ts`, `make-packs.ts`, `demo.sh` | `scripts/` | shared |

## Prerequisites

| Tool | Version |
|---|---|
| Node | 22 |
| pnpm | 10+ |
| Rust | stable (pinned in `rust-toolchain.toml`) |
| Solana CLI (Agave) | 4.1.2 |
| Anchor (via `avm`) | 1.2.2 |
| gitleaks | 8.x |

## Setup

```bash
git clone git@github.com:adithya-adee/INQUEST.git && cd INQUEST
pnpm install                  # also enables git hooks (core.hooksPath=.githooks)
cp .env.example .env          # fill in values; keypairs live in ~/.config/inquest/
```

_TODO: wallet funding, `scripts/setup-sas.ts`, gate deploy._

## Test

```bash
pnpm -r test                  # vitest across all TS packages
anchor test                   # gate program matrix on localnet
./scripts/demo.sh             # end-to-end (localnet, then devnet)
```

## Devnet deployment

| Item | Address |
|---|---|
| Gate program | _TBD_ |
| SAS credential | _TBD_ |
| SAS schema `inquest-asset-v1` | _TBD_ |
| Demo attestation | _TBD_ |

## Trust model

1. **Replayable (ships now):** deterministic pipeline; `inputs_hash` + `code_hash` on-chain; `inquest replay` lets anyone with the documents re-run and match.
2. **Quorum (stretch):** two independent verifiers must publish identical bytes.
3. **Attested hardware (roadmap):** TEE-held signer via Solana Confidential Compute.

## License

[MIT](LICENSE)
