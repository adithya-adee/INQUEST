# INQUEST

**INQUEST checks the evidence behind a real-world asset and puts the result on Solana as a time-limited
stamp. Any Solana app can then refuse an asset that isn't verified with a single instruction.**

[![CI](https://github.com/adithya-adee/INQUEST/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/adithya-adee/INQUEST/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**Try it live:** [INQUEST demo](https://web-one-ebon-43.vercel.app) · web app on Vercel, real transactions on
Solana devnet. Open the **Demo view** to see the issuer's Console and a partner marketplace side by side.<br>
**Demo video:** [watch the walkthrough](https://drive.google.com/file/d/1erdVP6qTeGAoLh37I5hwfUhSgs27N1au/view)<br>
**Enclave backend:** [`/attestation`](https://inquest-smwg.onrender.com/attestation) shows the simulated TEE's
identity (signing key, code hash, measurement, trust root). It runs on Render's free tier, so the first request
after a quiet spell can take about a minute.

![Demo view: the issuer's Console (left) rejects a forged grading slab, and the partner marketplace's purchase is blocked by Solana with AttestationMissing (right)](docs/images/demo-blocked.png)

*A forged grading slab: check C03 fails in the issuer's Console (left), the stamp is revoked, and the partner
marketplace's purchase is refused by the gate program with `AttestationMissing` (right). Simulated mode, as
the seal and tags say; the same flow runs as real transactions on localnet and devnet.*

## The problem

A tokenized asset is only as trustworthy as the paperwork behind it: the title, the valuation, the
insurance, the lien statement. Today nothing on chain checks that paperwork, so a marketplace or lender
either trusts the issuer blindly or re-does the diligence itself, off chain, for every asset.

## How it works

```mermaid
flowchart LR
    I["Issuer"] -- "1. evidence pack<br/>(PDFs + manifest)" --> Q["INQUEST<br/>checks C01–C08, NAV,<br/>Merkle evidence root"]
    Q -- "2. PASS: stamp<br/>(SAS attestation)" --> S[("Solana")]
    A["Any app<br/>(marketplace, lender)"] -- "3. require_verified(asset_id)" --> G["Gate program"]
    G -- "reads stamp" --> S
    G -- "valid stamp" --> OK["Sale goes through"]
    Q -. "4. forged evidence: FAIL<br/>closes the stamp" .-> S
    G -. "no valid stamp" .-> NO["Transaction refused"]
```

1. The issuer uploads an evidence pack: the asset's documents plus a manifest of their SHA-256 hashes.
2. INQUEST runs seven required checks (eight with issuer signatures), computes the NAV in integer minor
   units, and builds a salted Merkle root over every check record. A PASS becomes a stamp on Solana: a
   [Solana Attestation Service](https://github.com/solana-foundation/solana-attestation-service) (SAS)
   attestation holding the verdict, tier, NAV, evidence root and expiry.
3. Any app adds one instruction, `require_verified(asset_id)`, to its transaction (directly or by CPI). The
   gate program checks the stamp and either lets the transaction through or fails it with a named error.
4. If new evidence fails, publishing the FAIL closes the stamp, and every app that calls the gate refuses
   the asset from the next transaction on.

| Check | Real estate | Graded collectible |
|---|---|---|
| C01 | Files arrived intact (hashes match the manifest) | same |
| C02 | Owner matches on the manifest, title, valuation, insurance | Owner matches on the manifest, invoice, vault receipt, vault insurance |
| C03 | Survey number and asset ID match | Certificate number and card identity match on the certificate, vault receipt and invoice |
| C04 | Valuation within 12 months | Price appraisal within 90 days |
| C05 | Insurance in force | Vault insurance in force |
| C06 | Liabilities statement within 0.5% of declared | Lien statement within 0.5% of declared (no undisclosed liens) |
| C07 | Units match the unit register | Fractional shares match the share register |
| C08 (optional) | Title, valuation, insurance signed by trusted issuers (PAdES/CMS) | Certificate, vault receipt, insurance signed |

Check-by-check detail: [docs/evidence-api.md](docs/evidence-api.md#checks).

## Who uses it

INQUEST is a verification layer, not a marketplace. Think of a certificate authority for real-world
assets: the issuer gets its asset checked, INQUEST issues a time-limited stamp, and every app that trusts
INQUEST enforces it automatically.

| Who | Does | In the demo |
|---|---|---|
| **Issuer** (tokenization platform, asset owner) | Uploads the evidence pack, reads the report, decides to publish. The paying customer. | Console, `/console` |
| **Integrating app** (marketplace, lender) | Adds `require_verified(asset_id)` before a sale or a loan. Never sees the documents. | Tidemark, a demo partner marketplace, `/market` |
| **Auditor** (investor, lender, regulator) | Checks any record's Merkle proof against the root on Solana and replays the verification. | Auditor, `/audit`, and `pnpm inquest replay` |

## Why Solana

- **SAS attestations.** The stamp is a standard Solana Attestation Service attestation under the
  `inquest` credential and the `inquest-asset` v1 schema, readable by any program or client.
- **One gate any app can call.** `require_verified` is a read-only instruction. An app composes it into its
  own transaction, so the sale and the check succeed or fail together.
- **Revocation takes effect everywhere at once.** Closing the attestation is one transaction. There's no
  cache to expire or webhook to deliver: the next `require_verified` from any app fails with
  `AttestationMissing`.

The gate checks, in order, each with its own error: the account is owned by SAS, sits at the derived
address, comes from the trusted credential, schema and signer (with enclave mode, a registered enclave
key), hasn't expired and isn't stale, is for this `asset_id`, and records a PASS within the allowed tier
and required checks. Spec: [docs/contract/onchain-v1.md](docs/contract/onchain-v1.md).

## Live on devnet

The gate runs on devnet in **enclave mode 1**: it accepts only stamps signed by a registered enclave key.
Each address below was confirmed on devnet with a read-only RPC call on 2026-11-29. The enclave registration
is valid until 2026-12-28.

| Item | Address |
|---|---|
| Gate program | [`J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG`](https://explorer.solana.com/address/J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG?cluster=devnet) |
| Gate config | [`7obXKTyYUhTGk6LBSqh1ozj9bf1fX6mZoiJFXp1f5vGx`](https://explorer.solana.com/address/7obXKTyYUhTGk6LBSqh1ozj9bf1fX6mZoiJFXp1f5vGx?cluster=devnet) |
| SAS credential `inquest` | [`5oBfn6ubLZAkU4ZaVjqBAfAD5i2nAYkryCeKC29N9SBE`](https://explorer.solana.com/address/5oBfn6ubLZAkU4ZaVjqBAfAD5i2nAYkryCeKC29N9SBE?cluster=devnet) |
| SAS schema `inquest-asset` v1 | [`8aMftTjfMiScM74FkcNBgG1CzPoUe1siCrH3wfk4SYVj`](https://explorer.solana.com/address/8aMftTjfMiScM74FkcNBgG1CzPoUe1siCrH3wfk4SYVj?cluster=devnet) |
| Example attestation (`INQ-IN-2026-0001`, PASS, enclave-signed) | [`6X29rMo9RbHA84mxZ6NbbokKSMUuxEKLQoVmJFSCopz3`](https://explorer.solana.com/address/6X29rMo9RbHA84mxZ6NbbokKSMUuxEKLQoVmJFSCopz3?cluster=devnet) |
| Enclave signer (the gate config's `expected_signer`) | [`AZQKmGd7HPSZc6acV7xJFnUfXJBnr1feJLUyxTzgurKq`](https://explorer.solana.com/address/AZQKmGd7HPSZc6acV7xJFnUfXJBnr1feJLUyxTzgurKq?cluster=devnet) |
| EnclaveRecord for the registered enclave key | [`EXvAYQwnMQxfqDjRL9axAs8k8ZCCxLGU3QA1dy1igzc4`](https://explorer.solana.com/address/EXvAYQwnMQxfqDjRL9axAs8k8ZCCxLGU3QA1dy1igzc4?cluster=devnet) |

The enclave-signed run, end to end: stamp [published](https://explorer.solana.com/tx/3xi6PuKptNv5ypw8Q2BmZDNV1gzgkYnYuPryBJAWiZ6gWJ2MfVsTyTP4yftVYaE6H3ZMvZsihFFuVsw65XgCVAkW?cluster=devnet)
by the enclave key, `require_verified` [passes](https://explorer.solana.com/tx/4sveSggaWviEHFmT2p1fNnMuN91EQwaEE57e563bCroGLTFLUjnKwpZgcLDr9KPcEpJnPCYW5vUesUPsGrqrsQUE?cluster=devnet),
the stamp is [revoked](https://explorer.solana.com/tx/4ChbuGkfjfwEP3SnFgKsLGWWWBe9gSSAT5Ja7XicDPAJbpDrjKaqKNU47NVjCohaztJRsAtRVxTUmzJEHTy3MsZ7?cluster=devnet),
the next `require_verified` is [refused](https://explorer.solana.com/tx/3F8CcR3Xp1hA7XmJkNie5tBwvuYYXh9Q5GvmV8gcGbJx2hYeLtANxceu4XRhs7bnPAMDSKc9ieWbYbGrW1TZduQh?cluster=devnet)
with `AttestationMissing` (6000), then the stamp is [re-published](https://explorer.solana.com/tx/42aywT74hQhWHV6J1PNJBeHWqpvHNDHQvYXg6HeWshy7Lu6k1n72NZ5SBiaTU7J984z96uwta8x66H1pwjuaxc33?cluster=devnet)
and [passes again](https://explorer.solana.com/tx/4iXjtzubyH7rwtBqy5i6d7QVnH68LfTr89VksRYpJmNCrQ1RdYFKtqF6UswaYKkkBkDXckdxPDqFGPkpuGYcz56U?cluster=devnet).
Every transaction, including setup and enclave registration: [docs/devnet-transactions.md](docs/devnet-transactions.md).

## Try it yourself

Simulated mode needs no keys, wallet or RPC. It runs the real evidence API and the real publisher logic
against an in-memory SAS, and runs the gate's checks in contract order over the same account bytes. Every
on-chain step is labelled **Simulated**. Needs Node 22+ and pnpm 9 ([setup notes](docs/setup.md#requirements)).

```sh
git clone https://github.com/adithya-adee/INQUEST.git && cd INQUEST
pnpm install
cp .env.example .env                  # evidence API; the defaults work locally
cp web/.env.example web/.env.local    # web server; same API_KEY as .env

# terminal 1: evidence API (refuses to start if report code has uncommitted changes)
export INQUEST_CODE_HASH=$(git rev-parse HEAD)     # PowerShell: $env:INQUEST_CODE_HASH = git rev-parse HEAD
pnpm --filter @inquest/evidence-api start          # http://localhost:8000

# terminal 2: web
pnpm --filter @inquest/web dev                     # http://localhost:3100
```

Then open http://localhost:3100/demo: the issuer's Console on the left, the Tidemark marketplace on the
right.

1. **Inspect a clean pack.** In the Console, click **Inspect a pack** and choose
   [`samples/cindermaw-clean.zip`](samples/) (drop it on the dialog, or click **Use** next to the sample).
   The inspection starts at once: seven checks pass, then **Verified** with the NAV.
2. **Publish.** Click **Publish to Solana**: "Stamp created on Solana".
3. **Buy.** In Tidemark, click **Buy share**: **Purchase allowed by Solana**.
4. **Inspect the forged pack.** **Inspect another pack** → `samples/cindermaw-forged-slab.zip`. C03
   **Certificate matches** fails: the grading certificate says VLG-48213970, the vault receipt VLG-48213907.
5. **Publish the FAIL.** The stamp is revoked.
6. **Buy again.** **Blocked by Solana**: `require_verified` refused it with `AttestationMissing` (6000).
7. **Audit.** Inspect the clean pack again, publish it, then click **Check the evidence**: the Auditor walks a record's Merkle
   proof up to the root on Solana in your browser, and **Replay pack** re-runs the pipeline and compares
   all seven attested fields.

**Reset demo** (top right) restores the starting state. [`samples/`](samples/README.md) has 21 packs, each
with its expected result: every failure mode for the Cindermaw card and the property, a second clean card,
and signed packs for C08.

| | |
|---|---|
| ![Console: seven checks passed, Verified, NAV $48,000.00, stamp created on Solana](docs/images/console.png) | ![Tidemark: Verified by INQUEST, tier 3; purchase allowed by Solana](docs/images/market-allowed.png) |
| ![Tidemark after the forged slab: verification revoked; Blocked by Solana, AttestationMissing](docs/images/market-blocked.png) | ![Auditor: Merkle proof from a record up to the evidence root on Solana; replay: all 7 fields match](docs/images/auditor.png) |

### Tamper with it yourself

Change one byte of one document in the clean pack and upload it. macOS or Linux, from the repo root:

```sh
rm -rf /tmp/inquest-tamper /tmp/cindermaw-tampered.zip && mkdir /tmp/inquest-tamper
unzip -q samples/cindermaw-clean.zip -d /tmp/inquest-tamper
printf ' ' >> /tmp/inquest-tamper/price_appraisal.pdf      # one extra byte at the end of one PDF
zip -X -j /tmp/cindermaw-tampered.zip /tmp/inquest-tamper/manifest.json /tmp/inquest-tamper/*.pdf
```

Windows PowerShell, from the repo root:

```powershell
$t = "$env:TEMP\inquest-tamper"; Remove-Item -Recurse -Force $t, "$t.zip" -ErrorAction SilentlyContinue
Expand-Archive samples\cindermaw-clean.zip $t
Add-Content -NoNewline -Path "$t\price_appraisal.pdf" -Value " "    # one extra byte at the end of one PDF
Compress-Archive -Path "$t\*" -DestinationPath "$t.zip"
```

Upload the new zip in the Console. C01 **Files arrived intact** fails (`Hash mismatch vs manifest:
price_appraisal.pdf`). Publish it and the clean pack's live stamp is revoked; **Buy share** is now blocked
by Solana.

## Trust model

Each layer proves something specific, and none of them proves more than it says.

| Guarantee | Proves | Doesn't prove |
|---|---|---|
| **File hashes** (C01) | Each PDF is byte-identical to the one the manifest committed to. | That the manifest or the documents are true. |
| **Cross-document checks** (C02–C07) | The documents agree with each other and with the declared owner, liabilities and units, and are current at `as_of`. | That they're genuine: a forger who makes every document consistent passes. |
| **Issuer signatures** (C08) | A document was signed (PAdES/CMS) by a key chaining to a trusted issuer CA and wasn't changed after signing. A present but bad signature forces FAIL. | That the issuer's statement is true. The demo trust list is a synthetic TEST root; production needs the real issuers' CAs. |
| **Merkle evidence root** | A disclosed check record was part of the attested report, without revealing the other records (salted leaves). | That the record's content is correct. |
| **Replay** | The stamp is exactly what this code (`code_hash`) computes from these documents: same pack, secret and commit give a byte-identical report. | Anything the checks don't cover. Needs the documents and the issuer's `pack_secret`. |
| **TEE enclave** | With real hardware, the pipeline and the signing key run inside measured code, and the gate (enclave mode 1) accepts only a registered enclave key with the expected measurement. | Today the enclave runs in the dstack **simulator**, whose quotes chain to a local development root, not Intel. It demonstrates the flow, not hardware protection: whoever holds the enclave's app keys can sign as the enclave. |

**Trust ladder.** (1) **Replayable now:** anyone with the documents and the `pack_secret` can recompute any
stamp ([docs/replay.md](docs/replay.md)). (2) **Enclave-signed:** the devnet gate already accepts only
enclave-signed stamps, with the enclave running in the local simulator today and on Phala Cloud (Intel TDX) on
the roadmap. The on-chain contract calls this Level 3; Level 2, a second independent signer, has room reserved
in the gate config but isn't built.

## What's real and what's simulated

| | Status |
|---|---|
| Gate program, SAS credential and schema, gate config, EnclaveRecord, example attestation | **Real, on devnet** ([addresses](#live-on-devnet)) |
| Web app and enclave | **Hosted.** The web app runs on Vercel ([live demo](https://web-one-ebon-43.vercel.app), [docs/vercel.md](docs/vercel.md)). The enclave, with the evidence pipeline, sealed storage and the signer, runs on Render ([`inquest-smwg.onrender.com`](https://inquest-smwg.onrender.com/attestation), [docs/render.md](docs/render.md)) as a **simulated TEE**: the dstack simulator and a local Quoting Service on an ordinary server, with quotes chaining to a development root, not Intel hardware. The free instance's disk is temporary, so a restart clears stored packs (stamps on Solana are unaffected). Everything also runs locally ([docs/setup.md](docs/setup.md)). |
| Web demo, default `CHAIN_MODE=simulated` | **Simulated chain:** in-memory SAS and gate checks, labelled **Simulated** on screen. `CHAIN_MODE=chain` sends real transactions to localnet or devnet ([docs/setup.md](docs/setup.md#web-demo)). |
| Evidence packs | **Synthetic.** Every document, card, set, grader, vault, insurer, company and person is invented. |
| Document reading | Reads `Key: Value` text from machine-readable PDFs generated from templates. No OCR or AI extraction yet, so real-world scans won't parse. |
| Purchases | Demo only: no payment is taken. |

## Architecture and repo map

```
issuer ─▶ evidence API (or enclave) ─▶ report ─▶ publisher ─▶ SAS attestation on Solana
                                                                    ▲ reads
                              app ─▶ require_verified(asset_id) ─▶ gate program ─▶ PASS or named error
```

| Path | Owner | Purpose |
|---|---|---|
| `packages/core/` | Gopika | The frozen `inquest-report-v1` contract (zod), RFC 8785 canonical JSON, Merkle tree, hashes |
| `evidence-api/` | Gopika | Fastify API: ingest, checks C01–C08, NAV, Merkle root, replay CLI (`pnpm inquest replay`) |
| `fixtures/`, `samples/` | Gopika | Deterministic synthetic packs, report fixtures, JSON Schema, byte vectors, C08 test PKI (certs only); uploadable zips |
| `web/` | Gopika | Next.js demo: Console, Tidemark marketplace, Auditor, Demo view; simulated and real chain adapters; Vercel-ready |
| `programs/gate/` | Adii | Anchor 1.2.2 gate program: `require_verified`, config, enclave registry; LiteSVM tests against the real SAS binary |
| `programs/cpi-caller/` | Adii | Test-only program proving `require_verified` works through CPI (never deployed) |
| `publisher/` | Adii | Pulls reports from the API and reconciles the SAS attestation (create / refresh / close) |
| `enclave/` | Adii | dstack TEE service: the pipeline over sealed storage, quote binding, enclave signer; Render image (`enclave/Dockerfile.render`) |
| `cli/` | Adii | `inquest-cli check` / `derive`, independent Merkle proof verifier |
| `scripts/` | Adii | SAS setup, local stack (`local:up`), devnet setup and demo |
| `idl/` | Adii | Gate IDL and TypeScript types for clients |
| `docs/` | Shared | [Index of every doc](docs/README.md) |

## Tests and CI

```sh
pnpm typecheck && pnpm test && pnpm fixtures:check     # TypeScript: every package
anchor build && cargo test                             # gate program in LiteSVM
```

About 1,300 tests: nearly 1,200 in TypeScript (vitest, with fast-check property tests) across core, evidence
API, publisher, CLI, enclave, scripts and web, and about 100 Rust tests for the gate, whose LiteSVM matrix
exercises each check and its named error. CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml))
runs on every push and pull request:

- **TypeScript** on Node 22 and 26: lint, typecheck, all tests, fixtures regenerate byte-identical, report
  fixtures still match the pipeline at their own commit.
- **Solana:** `cargo fmt`, SBF build, committed IDL is current, clippy with warnings as errors, LiteSVM tests.
- **Secrets:** gitleaks over the full history (also a pre-commit hook).

More: [docs/setup.md](docs/setup.md#tests).

## Limitations and roadmap

- **Extraction.** Templates only today. Next: OCR and AI extraction from real documents, with
  cross-document checks on the extracted fields.
- **Real issuers and registries.** Check titles against land registries and certificates against graders'
  own records, and trust real issuers' signing CAs for C08.
- **Hardware enclave.** Deploy the enclave to Phala Cloud so quotes chain to Intel TDX, not a development
  root.
- **Guided pack creation** for issuers, in place of a hand-built manifest.
- **Bank-verified data sources** for regulated partners, such as India's Account Aggregator framework for
  liabilities and cash flows.
- **Durable backend storage.** Give the hosted enclave a persistent disk, so stored packs and the latest-pack
  index survive restarts.

## Team

- **Gopika ([Cephei18](https://github.com/Cephei18)):** evidence service, report contract, fixtures, web app.
- **Adii ([adithya-adee](https://github.com/adithya-adee)):** Solana layer (gate program, publisher, SAS
  setup, CLI), enclave and hosting.

## Docs

[Setup and running](docs/setup.md) · [Evidence API](docs/evidence-api.md) · [Replay](docs/replay.md) ·
[On-chain contract](docs/contract/onchain-v1.md) · [Local stack](docs/demo.md) · [Devnet](docs/devnet.md) ·
[Recording the demo](docs/web-demo.md) · [Vercel](docs/vercel.md) · [Render](docs/render.md) ·
[All docs](docs/README.md)

## Disclaimers

- **Synthetic sample data.** Every evidence pack in this repository is synthetic. It doesn't describe a
  real asset, company or person.
- **Not legal, accounting or valuation advice.** INQUEST checks documents for consistency and computes a
  NAV from them. It can't prove legal title on its own.
- **Devnet only.** Nothing is deployed to mainnet; the publisher, replay and web app refuse mainnet RPC URLs.

## License

[Apache-2.0](LICENSE)
