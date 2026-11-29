# INQUEST — project rules

Evidence-backed verification and NAV for real-world assets, enforced on Solana.
Source of truth: implementation plan v3.2 (see `docs/concept/`). When this file and the plan disagree, ask.

## Team and ownership
- **Engineer A** — evidence + NAV service (TypeScript, Node 22+; 26 tested): `packages/core`, `evidence-api/`, `fixtures/`.
- **Engineer B** — Solana layer (Rust/Anchor + TypeScript): `programs/gate/` (incl. `tests/`), `programs/cpi-caller/` (test-only), `publisher/`, `cli/`, `scripts/setup-sas.ts`.
- **Shared** — contract freeze, `scripts/demo.sh`, CI, README, video, submission.
- Do not edit the other engineer's directories without asking; open a PR instead.

## Hard rules
- **Languages:** TypeScript and Rust only. No Python, no other languages.
- **Toolchain:** Anchor **1.2.2** (installed via `avm`), Solana CLI **4.1.2**, Rust 1.89.0 (`rust-toolchain.toml`), Node 22+ (26 tested), pnpm 9 workspaces. Never use Anchor 2.0 RC.
- **Network:** localnet and devnet only. Never mainnet.
- **Frozen contract:** `inquest-report-v1` (zod schema in `packages/core`, `fixtures/report.schema.json`, report fixtures, Merkle spec, SAS field order). After the freeze, any change needs both engineers' sign-off.
- **SAS schema** `inquest-asset-v1` is immutable once created — create it only after the contract freeze. Fixed-size fields first, strings last.
- **Integers only** in anything hashed or attested: minor units, `fx_rate_e8`. No floats anywhere in canonical JSON.
- **Canonical JSON:** RFC 8785 via `canonicalize`, from `packages/core` only. Never hand-roll serialization.
- **Determinism:** same pack + same `pack_secret` + same `code_hash` → byte-identical report. Never introduce wall-clock time, randomness or map-order dependence into the pipeline.
- **Publisher** pulls reports from the API by `pack_id` with an API key. It never attests from caller-supplied JSON.
- **Gate** `require_verified` is read-only and checks, in order: owner = SAS → address = PDA → issuer/schema → expiry/stale → asset_id → PASS/tier/bitmap. Each failure has its named error.

## Secrets
- Keypairs live outside the repo (`~/.config/inquest/*.json`). Never commit `.env`, keypairs, or `target/deploy/*-keypair.json`.
- `gitleaks` runs on every commit (pre-commit hook). Do not bypass with `--no-verify`.
- Do not read or print `.env` or keypair files; use `.env.example` for reference.

## Testing
- Every check and every gate error gets one test that makes it pass **and** one that makes it fail. Write tests with the code, not after.
- TS: `vitest` (+ `fast-check` for property tests). Rust/Anchor: `cargo test` in LiteSVM with the devnet SAS binary (`programs/gate/tests/fixtures/sas.so`); run `anchor build` first.
- The TS encoder ↔ Rust parser boundary is pinned by the shared hex fixture in `fixtures/vectors/`.
- Merge to `main` only when CI is green. Each engineer reviews the other's PRs.

## Git workflow
- Work in worktrees: `../INQUEST-wt/<track>` on branch `<type>/<track>` (e.g. `feat/gate`, `feat/publisher`).
- Run `pnpm install` (or `git config core.hooksPath .githooks`) once per clone to enable hooks.
- **Commit messages:** concise and clean. Short imperative subject (≤ 72 chars), optional body of `-` bullet points. No essays.
- **No AI co-author trailers.** Never add `Co-Authored-By: Claude …` or any Claude/AI attribution to commits or PR descriptions. The `commit-msg` hook strips them.

Example:
```
Add require_verified expiry and stale checks

- Reject attestations past expiry with Expired
- Reject as_of older than max_age_secs with Stale
- Add gate matrix cases 7 and 8
```

## Working style
- Work through multi-step tasks to the end; only stop for genuine blockers, and list decisions made in the final report.
