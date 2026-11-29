# INQUEST

Document verification and evidence-backed NAV for real-world assets, enforced on Solana.

An evidence API turns an evidence pack (PDFs plus a manifest) into a check log, a NAV and a Merkle
evidence root. It handles two asset types: real estate and graded trading-card collectibles. A Solana layer publishes that result as a Solana Attestation Service (SAS) attestation,
and a gate program exposes `require_verified(asset_id)`, which any Solana app can call to refuse an asset
without a valid, fresh, passing attestation. A web demo shows the whole loop on a graded card: a verified
card can be bought; a forged slab is blocked by the gate.

![A verified card: seven checks passed, NAV computed, attestation published, purchase allowed](docs/images/verified.png)

> **Synthetic sample data.** Every evidence pack in this repository (`fixtures/`) is synthetic sample
> data. It does not describe a real asset, company or person.
>
> **Not legal, accounting or valuation advice.** INQUEST checks documents for consistency and computes a
> NAV from them. It cannot prove legal title on its own, and its output is not legal, accounting or
> valuation advice.

## Who uses INQUEST

INQUEST is a verification layer, not a marketplace. Think of a certificate authority for real-world assets:
an issuer submits an asset's evidence pack, INQUEST checks it (in enclave mode, inside a TEE: the demo runs
the local dstack simulator) and puts a time-limited stamp, a SAS attestation, on Solana. Any app that calls
`require_verified` then refuses an asset without a valid stamp, automatically.

| Who | Does | Where |
|---|---|---|
| **Issuer** (tokenization platform, asset owner) | Uploads the evidence pack, reads the report, publishes the result to Solana. The paying user. | Console, `/console` |
| **Integrating app** (marketplace, lender) | Adds one `require_verified(asset_id)` instruction (or a CPI) before a sale or a loan. Never uploads or sees documents. | its own program; in the demo, the Tidemark marketplace, `/market` |
| **Auditor** (investor, lender, regulator) | Checks any record's Merkle proof against the root on Solana and replays the verification. | Auditor, `/audit`; `pnpm inquest replay` |

## Repository layout

```
packages/core/   shared: zod report contract, canonical JSON, Merkle, hashes   (Engineer A)
evidence-api/    Fastify API, checks C01-C08, NAV, replay CLI, tests            (Engineer A)
fixtures/        packs.yaml, generated packs (packs/ real estate, collectibles/), report fixtures,
                 JSON Schema, vectors, trust/ (C08 test PKI, certs only)
docs/            evidence-api.md: API reference for the Solana layer; demo.md: local stack; web-demo.md: web demo runbook
programs/ tests/gate/ publisher/ cli/   Solana layer                            (Engineer B)
scripts/         setup-sas, local demo stack (local:up, local:demo, local:down), devnet:setup / devnet:demo
web/             Next.js demo frontend: Console, partner marketplace, auditor    (shared)
samples/         every fixture pack as a zip, ready to upload in the Console
```

## Architecture

```
                  evidence pack (manifest + PDFs)
                               │
                               ▼
  ┌──────────────── Evidence API ─────────────────┐
  │ checks C01-C08 · NAV · Merkle evidence root   │   real estate or collectible,
  │ report = inquest-report-v1 (canonical JSON)   │   same seven check slots
  └───────────────────────┬───────────────────────┘
                          │ GET /packs/{id}/report (API key)
                          ▼
                     Publisher ──SAS create / close──▶ SAS attestation (inquest-asset v1)
                                                              ▲ reads
          buyer's app ──require_verified(asset_id)──▶ Gate program ── PASS or named error

  web/ (Next.js) drives the same loop from a browser: it uploads a pack to the API, has the
  publisher reconcile the attestation, calls require_verified for a purchase, re-verifies Merkle
  proofs in the browser and replays the pack. Chain mode: simulated (in-memory SAS and gate, no
  keys) or devnet (real transactions).
```

- **Asset types.** `real_estate` (title, appraisal, insurance, liabilities, unit register) and
  `collectible` (grading certificate, vault receipt, invoice, price appraisal, vault insurance, lien
  statement, share register). Both produce the same report shape; see [Asset types](#asset-types).
- **Trust.** The API never sees chain keys; the publisher attests only reports it pulls from the API; the
  gate checks owner, address, issuer, expiry, freshness, asset and PASS in that order, each with its own
  error. Anyone with the documents and `pack_secret` can [replay](#replay) a report.

## Setup

Requires **Node 22 or later** and **pnpm 9** (the version is pinned in `package.json`).
**Node 26 is the tested version**: both developers use it, and CI runs every check on Node 26 and on Node 22
(the minimum in `engines`).

If `pnpm` isn't installed: on Node 22–24 run `corepack enable`; Node 25 and later no longer ship corepack,
so run `npm install -g pnpm@9` instead.

```sh
pnpm install
pnpm hooks                 # git hooks: gitleaks + fmt/lint pre-commit, strips AI trailers
cp .env.example .env       # then set API_KEY and PACK_SECRET_KEY
```

## Local demo (everything on this machine)

```sh
pnpm local:up && pnpm local:demo all && pnpm local:down
```

Solana test validator (SAS + gate), evidence API, publisher and gate on `127.0.0.1`: no devnet faucet or
cloud account. Prerequisites, expected output, the 3-minute demo script and the enclave signer path:
**[docs/demo.md](docs/demo.md)**.

## Devnet demo (your keys, public Explorer links)

```sh
ADMIN_KEYPAIR=… PUBLISHER_KEYPAIR=… CALLER_KEYPAIR=… pnpm devnet:setup && pnpm devnet:demo
```

After you deploy the gate to devnet, `devnet:setup` creates the SAS credential + schema and the gate Config
(idempotent, devnet genesis enforced), and `devnet:demo` runs pass / tamper / proof on devnet with an Explorer
link per transaction and writes `.devnet/links.md` for the two sections below. The web UI's chain mode
reads the same `.devnet/env` (`INQUEST_ENV_FILE=../.devnet/env`). Keys, funding, deploy, web UI:
**[docs/devnet.md](docs/devnet.md)**.

**Enclave on devnet:** the enclave can run locally (dstack simulator + local Quoting Service, private app
keys) while the gate on devnet runs enclave mode 1 and accepts only attestations the enclave signed:
`pnpm devnet:enclave`, then `pnpm devnet:setup --enclave-url http://127.0.0.1:8787` and `pnpm devnet:demo`
([docs/devnet.md#enclave-on-devnet](docs/devnet.md#enclave-on-devnet)). The quote verifies against the
local dev root, not Intel, so this shows the flow, not hardware protection. `--publisher-mode` switches back.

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

| Check | Tier | Required | Verified when |
|---|---|---|---|
| C01 transit integrity | 4 | yes | files match manifest hashes (excluded from tier) |
| C02 owner match | 3 | yes | owner agrees on manifest, title, appraisal, insurance |
| C03 asset ID match | 3 | yes | survey number and asset ID agree |
| C04 appraisal fresh | 3 | yes | valuation within 12 months of `as_of` |
| C05 insurance valid | 3 | yes | policy covers `as_of` |
| C06 liabilities match | 3 | yes | statement within 0.5% of declared |
| C07 NAV inputs | 3 | yes | NAV inputs present, units match register |
| C08 PDF signatures | 1 | no | issuer documents (real estate: title, appraisal, insurance; collectible: grading certificate, vault receipt, vault insurance) signed (PAdES/CMS) by issuers in the trust list |

C08 is not required, but a **failed** C08 (a present signature that is invalid, untrusted, expired at
`as_of`, or broken by edits after signing) forces `overall = FAIL`. Unsigned packs omit C08. The trust list
is the committed `fixtures/trust/roots.pem` (covered by `code_hash`; no env override), a synthetic TEST ONLY root,
and the signed test packs are committed as built (their TEST signing keys are never committed).
Production must trust the real issuers' CAs instead.

Full reference with examples, status codes and the report fields the publisher reads:
**[docs/evidence-api.md](docs/evidence-api.md)**.

### Asset types

The manifest's `asset_type` is `real_estate` or `collectible`. Both run the same seven check slots (C01–C07: same
IDs, tiers, required flags and bitmap), so the report shape is identical; only the check names, details and
source documents differ. A collectible pack holds a purchase invoice, grading certificate, vault custody receipt,
price appraisal, vault insurance, lien statement and fractional share register. C03 is where a forged grading
slab is caught: its certificate number doesn't match the vault receipt. See
[docs/evidence-api.md#asset-types](docs/evidence-api.md#asset-types) for the check-by-check table. C08 applies to both asset types (see above); unsigned packs of either type omit it.

Every card, card set, grading service, vault and company in the collectible fixtures is invented.

## Web demo

`web/` is a Next.js app with one screen per user. In the **Console** (`/console`) the issuer uploads a
pack, watches the checks arrive and publishes the result to Solana. **Tidemark** (`/market`), a demo
partner marketplace, reads the stamp and sends `require_verified` when someone presses Buy: a verified
card can be bought, a forged slab is blocked by the gate. The **Auditor** (`/audit`) re-verifies any
record's Merkle proof in the browser and replays the pack. `/demo` shows the Console and Tidemark side by
side.

### Quickstart (simulated mode, no keys)

Simulated mode runs the real evidence API and the real publisher logic against an in-memory SAS and
gate. No Solana keys, RPC or deploy needed; every on-chain step is labelled **Simulated**.

Needs Node 22+ and pnpm 9 (see [Setup](#setup) if `pnpm` is missing).

```sh
pnpm install
cp .env.example .env                  # evidence API; the defaults work locally
cp web/.env.example web/.env.local    # web server; same API_KEY as .env

# terminal 1: evidence API (refuses to start with uncommitted report code)
export INQUEST_CODE_HASH=$(git rev-parse HEAD)     # PowerShell: $env:INQUEST_CODE_HASH = git rev-parse HEAD
pnpm --filter @inquest/evidence-api start          # http://localhost:8000

# terminal 2: web
pnpm --filter @inquest/web dev                     # http://localhost:3100
```

Open http://localhost:3100/demo, then follow [Try it yourself](#try-it-yourself).

| | |
|---|---|
| ![Collection: two graded cards in their slabs](docs/images/collection.png) | ![Forged slab: C03 fails, attestation revoked, purchase blocked](docs/images/blocked.png) |
| ![Verified: checks passed, seal on the slab, purchase allowed](docs/images/verified.png) | ![Auditor: Merkle proof built up to the on-chain root; replay matches all seven fields](docs/images/auditor.png) |

### Try it yourself

With the web app running (the quickstart above is enough):

1. **Get a pack.** Any zip in [`samples/`](samples/) (expected results in [samples/README.md](samples/README.md)),
   or the **Download** link next to each sample in the Console.
2. **Upload it.** Open http://localhost:3100/console, drop the zip on the drop zone (or click it to choose
   the file) and press **Inspect pack**. **Use** next to a sample does the same without a download.
3. **Read the result.** Seven checks, then **Verified** (NAV, per share, evidence tier) or **Not verified**
   with the reason.
4. **Publish.** Press **Publish to Solana**. A PASS creates or refreshes the stamp; a FAIL revokes the stamp
   that's there.
5. **Buy.** Open the listing on Tidemark (**See it on the partner marketplace**, or
   http://localhost:3100/market/INQ-CL-2026-0001) and press **Buy share**: **Purchase allowed by Solana**
   with a stamp, **Blocked by Solana** without one.

Start with `cindermaw-clean.zip` (passes), then `cindermaw-forged-slab.zip` (C03 **Certificate matches**
fails). **Reset demo** (top right on the Console, Auditor and Demo view) puts the listed state back.

#### Tamper with it yourself

Change one byte of one document in the clean pack and upload it. From the repo root (macOS or Linux):

```sh
rm -rf /tmp/inquest-tamper /tmp/cindermaw-tampered.zip && mkdir /tmp/inquest-tamper
unzip -q samples/cindermaw-clean.zip -d /tmp/inquest-tamper
printf ' ' >> /tmp/inquest-tamper/price_appraisal.pdf      # one extra byte at the end of one PDF
# manifest.json and the PDFs at the top level of the zip, no folder (-j drops the paths)
zip -X -j /tmp/cindermaw-tampered.zip /tmp/inquest-tamper/manifest.json /tmp/inquest-tamper/*.pdf
```

Upload `/tmp/cindermaw-tampered.zip` in the Console. C01 **Files arrived intact** fails: the PDF no longer
matches the SHA-256 fingerprint recorded for it in `manifest.json` (the report says
`Hash mismatch vs manifest: price_appraisal.pdf`). Press **Publish to Solana** and the clean pack's live
stamp is revoked; **Buy share** on Tidemark is now blocked by Solana with `AttestationMissing` (6000). Any
other edit works too, for example overwriting a byte in place with
`printf 'X' | dd of=/tmp/inquest-tamper/price_appraisal.pdf bs=1 seek=200 conv=notrunc`.

### Chain mode (local stack or devnet)

Set `CHAIN_MODE=chain` in `web/.env.local` and restart the web server. Publishing then sends real SAS
transactions, and a refused purchase lands as a failed `require_verified` transaction linked on Solana
Explorer. `RPC_URL` picks the cluster: a localhost RPC is localnet, anything else devnet.

- **Local stack:** `pnpm local:up`, then `INQUEST_ENV_FILE=../.localnet/env` in `web/.env.local`; the web
  server reads the stack's settings from that file.
- **Devnet:** set the Solana variables (see `web/.env.example`): the gate deployed and configured, the SAS
  credential and schema, and funded publisher and caller keypairs. After `pnpm devnet:setup`,
  `INQUEST_ENV_FILE=../.devnet/env` supplies all of them ([docs/devnet.md](docs/devnet.md#point-the-web-ui-at-devnet)).
- **Enclave publish:** `PUBLISH_MODE=enclave` publishes through `POST {ENCLAVE_URL}/publish` with the
  bearer token, server-side; `direct` (this server signs with `PUBLISHER_KEYPAIR`) is the default. The
  devnet gate runs enclave mode 1, so on devnet use `PUBLISH_MODE=enclave` with
  `EVIDENCE_API_URL=<ENCLAVE_URL>` and `API_KEY` / `ENCLAVE_PUBLISH_TOKEN` from `.devnet/enclave-secrets`
  ([docs/devnet.md](docs/devnet.md#enclave-on-devnet)).

Recording the video: **[docs/web-demo.md](docs/web-demo.md)** (start order, reset, click path, gotchas).

```sh
pnpm --filter @inquest/web test       # chain adapters, enclave publish, Console flow, check rows, proof walk, reset, marketplace has no intake
pnpm --filter @inquest/web lint
```

## Replay

Anyone holding the documents and the sponsor's `pack_secret` can re-run the pipeline and compare it with the
attestation: `inputs_hash`, `evidence_root`, `overall`, `tier`, `nav_total_minor`, plus `asset_id` and
`code_hash`.

`FIXTURE_SECRET` is the report fixtures' public `pack_secret`, documented in [docs/evidence-api.md](docs/evidence-api.md#fixtures-for-your-tests) (32 bytes of `0x07`, as 64 hex characters).

```sh
pnpm inquest replay --pack fixtures/packs/clean \
  --secret "$FIXTURE_SECRET" \
  --asset INQ-IN-2026-0001 --source local --report fixtures/report_pass.json
```

- Exit code `0`: every field matches. `1`: at least one mismatch. `2`: couldn't replay (bad arguments, missing
  file, or source unavailable).
- `code_hash` is compared with your local `HEAD`. If they differ, replay prints the `git checkout` command
  to run; it never checks anything out itself. Uncommitted changes to report code count as a mismatch.
- `--source local --report <file>` compares against a report JSON. The default source, `devnet`, reads the
  SAS attestation from Solana: set `RPC_URL` (optional `RPC_URL_FALLBACK`), `SAS_CREDENTIAL` and `SAS_SCHEMA`
  (from `pnpm setup-sas`). It derives the address from `--asset` exactly as the gate does, checks the SAS owner,
  credential and schema, and exits `2` if the attestation is missing or revoked. Mainnet RPCs are refused.
- `--json` gives machine-readable output.

A collectible pack replays the same way:

```sh
pnpm inquest replay --pack fixtures/collectibles/cindermaw/clean \
  --secret "$FIXTURE_SECRET" \
  --asset INQ-CL-2026-0001 --source local --report fixtures/report_collectible_pass.json
```

`fixtures/report_pass.json` was generated at commit `d82c493`; the collectible report fixtures at `c56ff75`. Run the command above at that commit and
every field matches; at a later commit only `code_hash` differs.

## Tests

```sh
pnpm typecheck
pnpm test              # unit, property, API, determinism, code_hash guard, replay
pnpm fixtures:check    # report fixtures still match the pipeline; schema and Merkle vectors valid
pnpm fixtures          # regenerate fixtures; rewrites only stale report fixtures (refuses with uncommitted report code)
```

CI (`.github/workflows/ci.yml`) runs all of the above on Node 26 and Node 22 on every push, and fails if regenerated
fixtures differ from the committed ones.

## Solana layer

Engineer B. Spec: **[docs/contract/onchain-v1.md](docs/contract/onchain-v1.md)**.

```
 Evidence API ──report──▶ Publisher ──SAS Create/Close──▶ SAS attestation
                                                              ▲ reads
                     app ──CPI require_verified(asset_id)──▶ Gate program
```

| Component | Path | Does |
|---|---|---|
| Gate program (Anchor 1.2.2) | `programs/gate/` | `init_config` (upgrade authority only), `update_config`, `require_verified`; enclave mode: `register_enclave`, `revoke_enclave`, `set_enclave_policy` |
| Test-only CPI caller | `programs/cpi-caller/` | proves `require_verified` works and propagates errors through CPI (never deployed) |
| Publisher | `publisher/` | pulls `GET /packs/{id}/report`, encodes the attestation, reconciles (create / close+create in one tx / close) |
| SAS setup | `scripts/setup-sas.ts` | creates credential `inquest` and schema `inquest-asset` v1 (dry run by default) |
| Devnet setup + demo | `scripts/devnet.ts`, `scripts/devnet-enclave.ts` | `pnpm devnet:setup` / `pnpm devnet:demo` with your keys; `--enclave-url` + `pnpm devnet:enclave` for enclave mode 1 ([docs/devnet.md](docs/devnet.md)) |
| Enclave app keys | `enclave/scripts/appkeys.ts` | `pnpm enclave:appkeys --out <path>`: private dstack simulator keys (the enclave's signing and storage keys derive from them) |
| Demo CLI | `cli/` | `inquest-cli check --asset <id>`, `inquest-cli derive --asset <id>` |
| Shared vector | `fixtures/vectors/attestation.json` | exact attestation bytes produced by the real SAS program |
| Client IDL | `idl/inquest_gate.json`, `idl/inquest_gate.ts` | Anchor IDL + TS types for clients (CI fails if stale; regenerate with `anchor idl build -p inquest_gate -o idl/inquest_gate.json -t idl/inquest_gate.ts`) |

Toolchain: Rust 1.89.0 (pinned), Solana CLI 4.1.2, Anchor 1.2.2 (via `avm`).

```sh
anchor build                         # gate + cpi-caller
cargo test                           # LiteSVM, real devnet SAS binary: gate matrix, enclave mode, hardening
pnpm --filter @inquest/publisher test
pnpm --filter @inquest/cli test
pnpm setup-sas                       # dry run: prints derived credential/schema addresses
```

## Program IDs and addresses (devnet)

<!-- generated by pnpm devnet:demo on 2026-11-28T19:18:59.320Z against devnet -->

| Item | Address |
|---|---|
| Gate program | [`J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG`](https://explorer.solana.com/address/J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG?cluster=devnet) |
| SAS program | [`22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG`](https://explorer.solana.com/address/22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG?cluster=devnet) |
| SAS credential `inquest` | [`5oBfn6ubLZAkU4ZaVjqBAfAD5i2nAYkryCeKC29N9SBE`](https://explorer.solana.com/address/5oBfn6ubLZAkU4ZaVjqBAfAD5i2nAYkryCeKC29N9SBE?cluster=devnet) |
| SAS schema `inquest-asset` v1 | [`8aMftTjfMiScM74FkcNBgG1CzPoUe1siCrH3wfk4SYVj`](https://explorer.solana.com/address/8aMftTjfMiScM74FkcNBgG1CzPoUe1siCrH3wfk4SYVj?cluster=devnet) |
| Gate config (PDA `["config"]`) | [`7obXKTyYUhTGk6LBSqh1ozj9bf1fX6mZoiJFXp1f5vGx`](https://explorer.solana.com/address/7obXKTyYUhTGk6LBSqh1ozj9bf1fX6mZoiJFXp1f5vGx?cluster=devnet) |
| PASS attestation for `INQ-IN-2026-0001` | [`6X29rMo9RbHA84mxZ6NbbokKSMUuxEKLQoVmJFSCopz3`](https://explorer.solana.com/address/6X29rMo9RbHA84mxZ6NbbokKSMUuxEKLQoVmJFSCopz3?cluster=devnet) |
| Admin (credential authority, config admin) | [`GPmNV1GJnfradnMxu5mUaiGW6cgKZkLKnBMHXLZRZgCH`](https://explorer.solana.com/address/GPmNV1GJnfradnMxu5mUaiGW6cgKZkLKnBMHXLZRZgCH?cluster=devnet) |
| Enclave signer (authorized signer, `expected_signer`) | [`AZQKmGd7HPSZc6acV7xJFnUfXJBnr1feJLUyxTzgurKq`](https://explorer.solana.com/address/AZQKmGd7HPSZc6acV7xJFnUfXJBnr1feJLUyxTzgurKq?cluster=devnet) |
| EnclaveRecord (PDA `["enclave", signer]`) | [`EXvAYQwnMQxfqDjRL9axAs8k8ZCCxLGU3QA1dy1igzc4`](https://explorer.solana.com/address/EXvAYQwnMQxfqDjRL9axAs8k8ZCCxLGU3QA1dy1igzc4?cluster=devnet) |
| Publisher (authorized signer, not accepted by the gate in enclave mode 1) | [`GYcNqEAfAi3vAopf9UgvyU6n7z1C1jgsZ8oxe18a9vDD`](https://explorer.solana.com/address/GYcNqEAfAi3vAopf9UgvyU6n7z1C1jgsZ8oxe18a9vDD?cluster=devnet) |

## Explorer links

Asset `INQ-IN-2026-0001`, evidence pipeline and signer at commit `8e4afe6168eb8835f7bf2e52057012187c250c55`, signed inside the enclave (local dstack simulator, dev root). The gate runs enclave mode 1: it accepts only attestations signed by the registered enclave key with measurement (RTMR3) `f28a1490ee924e93…`. Quote verified against INQUEST local dev root (sha256:816fe18c51044d2b1e45900e0cbdba6d3bffa7e0eee532b5a7137a594e90ca6f): local dev root, not Intel. The quote is re-signed by the local Quoting Service; this proves the flow, not hardware.

| Step | Transaction |
|---|---|
| PASS attestation published (refresh, enclave) | [`3xi6PuKp…5XgCVAkW`](https://explorer.solana.com/tx/3xi6PuKptNv5ypw8Q2BmZDNV1gzgkYnYuPryBJAWiZ6gWJ2MfVsTyTP4yftVYaE6H3ZMvZsihFFuVsw65XgCVAkW?cluster=devnet) |
| `require_verified` OK + `Verified` event (caller) | [`4sveSgga…GrqrsQUE`](https://explorer.solana.com/tx/4sveSggaWviEHFmT2p1fNnMuN91EQwaEE57e563bCroGLTFLUjnKwpZgcLDr9KPcEpJnPCYW5vUesUPsGrqrsQUE?cluster=devnet) |
| attestation revoked: SAS `CloseAttestation` (enclave) | [`4ChbuGkf…HTy3MsZ7`](https://explorer.solana.com/tx/4ChbuGkfjfwEP3SnFgKsLGWWWBe9gSSAT5Ja7XicDPAJbpDrjKaqKNU47NVjCohaztJRsAtRVxTUmzJEHTy3MsZ7?cluster=devnet) |
| `require_verified` refused: `AttestationMissing` (6000), failed tx (caller) | [`3F8CcR3X…W1TZduQh`](https://explorer.solana.com/tx/3F8CcR3Xp1hA7XmJkNie5tBwvuYYXh9Q5GvmV8gcGbJx2hYeLtANxceu4XRhs7bnPAMDSKc9ieWbYbGrW1TZduQh?cluster=devnet) |
| PASS attestation re-published (create, enclave) | [`42aywT74…wjuaxc33`](https://explorer.solana.com/tx/42aywT74hQhWHV6J1PNJBeHWqpvHNDHQvYXg6HeWshy7Lu6k1n72NZ5SBiaTU7J984z96uwta8x66H1pwjuaxc33?cluster=devnet) |
| `require_verified` OK on the live attestation (end state) | [`4iXjtzub…uGYcz56U`](https://explorer.solana.com/tx/4iXjtzubyH7rwtBqy5i6d7QVnH68LfTr89VksRYpJmNCrQ1RdYFKtqF6UswaYKkkBkDXckdxPDqFGPkpuGYcz56U?cluster=devnet) |

Setup:

| Step | Transaction |
|---|---|
| SAS credential `inquest` created | [`2SfVCvHi…NR4H2Nt4`](https://explorer.solana.com/tx/2SfVCvHidBzCqNAmVck3mUD94txXgafZaagRbCU2YQagQoaJWGGacTrrYzZufqZ5WRQXvAJcar9gaGRyNR4H2Nt4?cluster=devnet) |
| SAS schema `inquest-asset` v1 created | [`5ggEDDUp…SrxTzCDW`](https://explorer.solana.com/tx/5ggEDDUpzd4h8wAWscf9YQSPWtaMoxZPDkhhJQN9myJWJanqng9JC2ChPmCSHBCSx6EKbi18JWf1Fr2USrxTzCDW?cluster=devnet) |
| gate `init_config` | [`3dMoQQag…n9LhZ39J`](https://explorer.solana.com/tx/3dMoQQagKb1j5mfLsc2fWsS1FoXUrQFbR7Dnyd3X8YHUgND7rsVn5AYCfLpqCCFPkCcNZ1UzgYKRUQRgn9LhZ39J?cluster=devnet) |
| SAS authorized signers = [publisher, enclave] | [`37eKwj2V…urXVqtae`](https://explorer.solana.com/tx/37eKwj2VuquutF9FPj2ciPRZp8DQrGCcwfGdrMG5LVRevwrsJ3XqDCcfHQXAHY3NekdniAmpxgCGGXWiurXVqtae?cluster=devnet) |
| gate enclave mode: `register_enclave` + `update_config` (expected_signer = enclave) + `set_enclave_policy(1)` | [`5AvMsavW…xwrFzPsm`](https://explorer.solana.com/tx/5AvMsavWgSVsCcpZuqcsUT4CW4dZMGABy4AqV3QhYV5ejAPH8Ldv9vit1jurvQWeYgt9vmjFnybnbWArxwrFzPsm?cluster=devnet) |

The gate call that fails (`AttestationMissing`, 6000) was sent with `skipPreflight` so the refusal is recorded on-chain. The PASS attestation above is left live: `inquest-cli check --asset INQ-IN-2026-0001` succeeds until it expires.

## License

[MIT](LICENSE)
