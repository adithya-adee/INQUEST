# INQUEST local demo

The whole stack runs on this machine: a Solana test validator with the real SAS program and the INQUEST
gate, the evidence API, the publisher and the demo CLI. You don't need a devnet faucet, a cloud account
or keys from `~/.config`. Every client talks to `127.0.0.1` only.

```
 fixtures/packs/*  ──POST /packs, /run──▶  evidence API (127.0.0.1:8000)
                                               │ GET /packs/{id}/report (API key)
                                               ▼
                                   publisher (local key)  ─or─  enclave service (ENCLAVE_URL)
                                               │ SAS CreateAttestation / CloseAttestation
                                               ▼
              solana-test-validator (127.0.0.1:8899): SAS 22zoJ…4BdG + gate J2hZ…GtVG
                                               ▲
                     caller ── require_verified(INQ-IN-2026-0001) ── Verified event / named error
```

In [enclave mode](#enclave-mode-enclave_url-pipeline-and-signer-inside-the-tee) the enclave replaces both the
evidence API and the publisher: it runs the pipeline over sealed storage and signs its own report.

## Prerequisites

| Tool | Version | Check |
|---|---|---|
| Node | 22+ (26 tested) | `node -v` |
| pnpm | 9 (from `packageManager`) | `pnpm -v` |
| Solana CLI (`solana-test-validator`) | 4.1.2 | `solana-test-validator --version` |
| Rust + `cargo build-sbf` | 1.89 (`rust-toolchain.toml`) | only to build the gate |

```sh
pnpm install
cargo build-sbf --manifest-path programs/gate/Cargo.toml   # -> target/deploy/inquest_gate.so (local:up builds it if missing)
```

The SAS binary is the devnet dump checked in at `programs/gate/tests/fixtures/sas.so`.

**Commit before you start.** The evidence API refuses to start if report-producing code (`evidence-api/`,
`packages/core/`, root `package.json`, lockfile, workspace or tsconfig files) has uncommitted changes, and
`replay` compares the attested `code_hash` with your `HEAD`. `local:up` checks this first and tells you
which files are dirty.

## Commands

```sh
pnpm local:up                 # validator + keys + SAS + gate config + evidence API
pnpm local:demo all           # or one step: pass | tamper | proof | replay
pnpm local:down               # stop everything, delete the ephemeral keys and env
```

### What `local:up` does

1. Builds the gate if `target/deploy/inquest_gate.so` is missing, and stops a previous local stack.
2. Starts `solana-test-validator --reset --ledger .localnet/ledger --bind-address 127.0.0.1
   --gossip-port 8901 --dynamic-port-range 8902-9100 --bpf-program <SAS> sas.so --upgradeable-program
   <GATE> inquest_gate.so <admin pubkey> --quiet` in the background (the gate is loaded upgradeable with the
   local admin key as upgrade authority, because `init_config` only accepts the upgrade authority) and waits
   for `getHealth` = ok, both programs to be executable and the gate's upgrade authority to be the admin.
   The gossip port and dynamic port range are moved because the validator's default range starts at 8000,
   which is the evidence API's port. The test validator always binds its RPC (8899/8900) and faucet (9900) to all
   interfaces and has no flag to change that. Every INQUEST client uses `127.0.0.1` only.
3. Generates fresh `admin`, `publisher` and `caller` keys in `.localnet/keys/{admin,publisher,caller}.json`
   (Solana CLI JSON, mode 0600, git-ignored) and airdrops SOL to them.
4. SAS setup with the same builders as `pnpm setup-sas`: credential `inquest` (authority = admin,
   authorized signers = [publisher]) and schema `inquest-asset` v1.
5. Gate `init_config` (encoded from `idl/inquest_gate.json`, signed by the admin = upgrade authority, passing the
   gate program and its ProgramData): credential, schema,
   `expected_signer` = publisher, `max_tier` 3, `required_bitmap` 127, `max_age_secs` 90 days. It reads
   the Config account back and checks the fields.
6. Writes `.localnet/env` (`RPC_URL`, `SAS_CREDENTIAL`, `SAS_SCHEMA`, `GATE_PROGRAM_ID`, `GATE_CONFIG`,
   `ADMIN_KEYPAIR`/`PUBLISHER_KEYPAIR`/`CALLER_KEYPAIR` paths, random `API_KEY` and `PACK_SECRET_KEY`,
   `EVIDENCE_API_URL`, `INQUEST_CODE_HASH` = `HEAD`). Load it into a shell with `set -a; . .localnet/env; set +a`.
7. Starts the evidence API on `127.0.0.1:8000` (`--api-port` or `LOCAL_API_PORT` to change it), with
   `DATA_DIR=.localnet/data` and `INQUEST_ENV_FILE=none` so it never reads a `.env`. It waits until `/health`
   reports the expected `code_hash`.

Logs go to `.localnet/logs/{validator,evidence-api}.log`. `local:down` keeps the logs and the ledger; the
next `local:up` resets the ledger.

### What `local:demo` asserts

| Step | Does | Asserts |
|---|---|---|
| `pass` | upload `fixtures/packs/clean` → run → publish → `require_verified(INQ-IN-2026-0001)` | report PASS, bitmap 127; publish `create`; the gate tx succeeds and its `Verified` event (decoded from the logs) carries the report's NAV, tier, bitmap, `evidence_root`, `inputs_hash` and the published attestation address |
| `tamper` | upload `fixtures/packs/tampered_owner` (same asset, appraisal owner changed) → run → publish → same `require_verified` | report FAIL with C02 not verified; publish `revoke` (or `noop` if nothing was attested); the attestation account is gone; the gate fails with `AttestationMissing` (6000) |
| `proof` | `inquest-cli proof --pack <clean pack_id> --record C:C02 --asset INQ-IN-2026-0001 --rpc http://127.0.0.1:8899` | exit 0, `verified: true`, root read from the attestation. If the attestation is missing (after `tamper`), the clean pack's PASS is re-published first |
| `replay` | `pnpm inquest replay --pack fixtures/packs/clean --secret <pack_secret> --asset INQ-IN-2026-0001 --source devnet` with `RPC_URL=http://127.0.0.1:8899` | exit 0, `RESULT: MATCH (all fields)`. The source is named `devnet`, but it reads whatever `RPC_URL` points at |

Any surprise makes the step print `DEMO FAILED: <reason>` and exit 1. `pass` saves the clean pack's id and
secret in `.localnet/demo-state.json` so `proof` and `replay` can run on their own. Without it, they run `pass`
first.

Child processes (publisher, cli, replay) get only `PATH`/`HOME`/`TMPDIR` plus `.localnet/env`. An `RPC_URL`
or keypair variable exported in your shell never leaks into the demo.

## Expected output

Real run (`pnpm local:up && pnpm local:demo all && pnpm local:down`). Keys, addresses, pack IDs, roots and
signatures change on every run. The verdicts, NAV, tier, bitmap, `inputs_hash` and error codes don't.

```text
==> generating ephemeral keys in .localnet/keys/
    admin     F8si87c2U7rnkakC7yGcknNSsTWLyqMMGQt3ky3PBvK4
    publisher 33uYei5vuDLQWktkg7EyE8o1u242mJAGbHpR1j7cuw79
    caller    DiDvQ9xosi7rmbkDGi7Dv8dB1evtjLByaXZgVyzZZZUC
==> starting solana-test-validator (SAS + gate preloaded)
    RPC http://127.0.0.1:8899 healthy; SAS 22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG and gate J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG loaded
    gate upgrade authority = admin F8si87c2U7rnkakC7yGcknNSsTWLyqMMGQt3ky3PBvK4
==> airdropping SOL
    admin +100 SOL
    publisher +100 SOL
    caller +10 SOL
==> SAS setup: credential "inquest" + schema "inquest-asset" v1
    credential 8szpECE1a7axGvqJ7rxMjLNpPUAwAEYgmZDNxzLg8JeJ: 4aW17wLT…
    schema Ffe2YeVPdzhDAYkBhqnmsxo8Cymo1yj81CVWvr1jCZ47: 5KdmSm2z…
==> gate init_config (expected_signer = publisher, max_tier 3, required_bitmap 127, max_age 90 days)
    config 7obXKTyYUhTGk6LBSqh1ozj9bf1fX6mZoiJFXp1f5vGx: 4RgYFY6U…
    config verified: expected_signer 33uYei5vuDLQWktkg7EyE8o1u242mJAGbHpR1j7cuw79, enclave_mode 0
    wrote …/.localnet/env
==> starting the evidence API on http://127.0.0.1:8000
    healthy, code_hash 77b2273028c256291ef16883934aa12bb4177c9f

local stack up. signer: local publisher 33uYei5vuDLQWktkg7EyE8o1u242mJAGbHpR1j7cuw79

INQUEST local demo  rpc http://127.0.0.1:8899  api http://127.0.0.1:8000  signer local

[pass] clean evidence pack -> PASS -> attestation -> gate lets the caller through
  upload   fixtures/packs/clean -> pk_392fed3320be9c03f6c435aacfd5b39a (asset INQ-IN-2026-0001)
  run      overall PASS, tier 3, checks_bitmap 127, NAV INR 12,500,000.00
           evidence_root 3293fa93afd75851002a67f295e62b05622565d0711be604eafdd9da76892222
  publish  [local signer] action=create attestation=3vFFbZhzvdmRbG376X2muHeqKa7UzFeMyFm8MxyPVMN9 tx=3GRwPVNL…
  gate     require_verified(INQ-IN-2026-0001) OK  tx=FP18aeM2…
           Verified event: NAV INR 12,500,000.00, tier 3, checks_bitmap 127
           evidence_root 3293fa93afd75851002a67f295e62b05622565d0711be604eafdd9da76892222  expiry 2027-02-26T00:00:00.000Z
  => PASS: attested on-chain and accepted by the gate

[tamper] same asset, owner name changed in the appraisal -> FAIL C02 -> attestation revoked -> gate refuses
  upload   fixtures/packs/tampered_owner -> pk_f28dc5784c6b6af84d74fa8789a60c2d (asset INQ-IN-2026-0001)
  run      overall FAIL, tier 3, checks_bitmap 125, NAV INR 12,500,000.00
           evidence_root 27388bc0a288a4a7d7ce71249e01cb29efb3c5d165c8fd58e25180e999362a19
           C02 failed: Owner mismatch: declared="SHAKTI HOLDINGS PVT LTD", title="SHAKTI HOLDINGS PVT LTD", appraisal="SHAKTI VENTURES PVT LTD", insurance="SHAKTI HOLDINGS PVT LTD"
  publish  [local signer] action=revoke attestation=3vFFbZhzvdmRbG376X2muHeqKa7UzFeMyFm8MxyPVMN9 tx=2qzjj2sZ…
  gate     require_verified(INQ-IN-2026-0001) REFUSED: AttestationMissing (6000)
  => FAIL: the attestation is gone and the same call now fails

[proof] one record (C:C02 owner match) proven against the evidence_root read from the attestation
  (attestation missing: re-publishing PASS for pk_392fed3320be9c03f6c435aacfd5b39a)
  publish  [local signer] action=create attestation=3vFFbZhzvdmRbG376X2muHeqKa7UzFeMyFm8MxyPVMN9 tx=2PcSd8Vi…
  $ inquest-cli proof --pack pk_392fed3320be9c03f6c435aacfd5b39a --record C:C02 --asset INQ-IN-2026-0001 --rpc http://127.0.0.1:8899
  {"command":"proof","pack_id":"pk_392fed3320be9c03f6c435aacfd5b39a","record_id":"C:C02","root_source":"attestation","asset_id":"INQ-IN-2026-0001","attestation":"3vFFbZhzvdmRbG376X2muHeqKa7UzFeMyFm8MxyPVMN9","attestation_expiry":"1803600000","verified":true,"leaf_ok":true,"expected_root":"3293fa93…","computed_root":"3293fa93…","computed_leaf":"46f74504…"}
  => PROOF: the record's Merkle path reaches the attested evidence_root

[replay] auditor re-runs the pipeline from the documents + pack_secret and compares with the chain
  $ pnpm inquest replay --pack fixtures/packs/clean --secret <pack_secret> --asset INQ-IN-2026-0001 --source devnet   (RPC_URL=http://127.0.0.1:8899)
  | INQUEST replay  asset INQ-IN-2026-0001  source devnet
  | attestation expires_at 1803600000
  |
  |   asset_id         match     INQ-IN-2026-0001
  |   inputs_hash      match     2478490b12997e310c221f740b25fc3ad6f1aff600941eb82e0ac169131fcadc
  |   evidence_root    match     3293fa93afd75851002a67f295e62b05622565d0711be604eafdd9da76892222
  |   overall          match     PASS
  |   tier             match     3
  |   nav_total_minor  match     1250000000
  |   code_hash        match     77b2273028c256291ef16883934aa12bb4177c9f
  |
  | RESULT: MATCH (all fields)
  => REPLAY: every attested field reproduced locally

ALL GOOD: pass, tamper, proof, replay

==> stopped validator (pid 12290)
==> stopped api (pid 12535)
local stack down; removed ephemeral keys and env (logs kept in …/.localnet/logs)
```

## 3-minute demo script

Run `pnpm local:up` before you start talking (it takes about 20 s). Keep two panes open: the demo, and
`tail -f .localnet/logs/evidence-api.log`.

| Time | Say | Do |
|---|---|---|
| 0:00–0:20 | "Tokenized real-world assets are only as good as the paperwork behind them. INQUEST checks the evidence pack, computes a NAV and puts the result on Solana, where any program can refuse an asset that isn't verified." | Show the diagram above. |
| 0:20–1:00 | "Here's a clean pack for a property: title, appraisal, insurance, liabilities and a unit register. The evidence API runs seven checks, computes NAV in minor units and builds a salted Merkle root over every record." | `pnpm local:demo pass`. Point at `PASS, tier 3, checks_bitmap 127, NAV INR 12,500,000.00`. |
| 1:00–1:30 | "The publisher pulls the report by pack ID and writes a standard SAS attestation. An app calls `require_verified` and gets a `Verified` event with the NAV and the evidence root. That one call is all an integrator writes." | Same output: `action=create`, then `require_verified … OK` and the event line. |
| 1:30–2:10 | "Now someone changes the owner's name on the appraisal. Same asset, same call. C02 fails, the publisher revokes the attestation, and the gate refuses with a named error. No one had to notice it by hand." | `pnpm local:demo tamper`. Point at `C02 failed: Owner mismatch …` and `REFUSED: AttestationMissing (6000)`. |
| 2:10–2:40 | "You don't have to trust our server. Any single record can be proven against the root that's on-chain, and an auditor with the documents and the pack secret can replay the whole pipeline and compare every attested field." | `pnpm local:demo proof` then `pnpm local:demo replay`. Point at `verified: true` and `RESULT: MATCH (all fields)`. |
| 2:40–3:00 | "Next on the trust ladder, the signing key moves into a TEE. The gate already enforces a registered enclave measurement, so the operator can't sign by itself." | Show `docs/contract/onchain-v1.md` §15, or run with `ENCLAVE_URL` (below). |

Fallback: if anything breaks live, `pnpm local:down && pnpm local:up && pnpm local:demo all` gets you back to
a clean state in under a minute.

## Enclave mode (`ENCLAVE_URL`): pipeline and signer inside the TEE

By default the external evidence API computes reports and the local publisher key signs them. In
enclave mode the enclave service (`enclave/`, a dstack TEE app; locally the dstack simulator plus a
local Quoting Service) does both:

```
PDFs ─► enclave: evidence pipeline (evidence-api code, unchanged) + sealed storage ─► report
        └─ POST /publish {pack_id}: reconcile from its own stored report, signed with the enclave key
           ─► SAS attestation ─► gate (expected_signer = enclave key, EnclaveRecord required)
```

The quote's `code_hash` therefore covers the checks, the NAV and the Merkle tree, and the operator
cannot supply a report: there is no external evidence API in this mode. Everything for a pack
(manifest, PDFs, `pack_secret`, report) is stored under `ENCLAVE_DATA_DIR` (`.localnet/enclave-data`)
as AES-256-GCM ciphertext only, under a key the enclave derives from dstack
(`GetKey("inquest/storage/v1")`). Details are in [enclave/README.md](../enclave/README.md).

> **Honest caveat:** with the simulator the storage and signing keys come from the simulator's fixed
> app keys, so they are reproducible and **not hardware-protected**. Locally this demonstrates the flow,
> not confidentiality. On Phala Cloud the keys are derived by the dstack KMS from the app identity; a new
> build gets a different storage key unless the KMS policy allows migration.

The enclave's keys are stable across restarts, and it reads its settings at startup, which gives a
two-phase start:

```sh
# 0. local TEE environment: dstack simulator + local Quoting Service
enclave/scripts/simulator.sh start
# 1. enclave up (any env) so local:up can read /attestation and /health; default 127.0.0.1:8787
INQUEST_CODE_HASH=$(git rev-parse HEAD) DSTACK_SIMULATOR_ENDPOINT=http://127.0.0.1:8090 pnpm --filter @inquest/enclave start
# 2. local stack in enclave mode (no external evidence API is started)
ENCLAVE_URL=http://127.0.0.1:8787 pnpm local:up     # or: pnpm local:up -- --enclave-url http://127.0.0.1:8787
# 3. restart the enclave with the stack env: API_KEY (for /report and /proof), ENCLAVE_PUBLISH_TOKEN,
#    ENCLAVE_DATA_DIR, INQUEST_CODE_HASH, RPC_URL, SAS_CREDENTIAL, SAS_SCHEMA, GATE_PROGRAM_ID
bash -c 'set -a; . .localnet/env; set +a; DSTACK_SIMULATOR_ENDPOINT=http://127.0.0.1:8090 exec pnpm --filter @inquest/enclave start'
# 4. demo: upload + run on the enclave, publish via the enclave, proof from the enclave, replay vs chain
pnpm local:demo all
```

In enclave mode `.localnet/env` sets `EVIDENCE_API_URL` to `ENCLAVE_URL`, so the demo's uploads
and `/run`, and `inquest-cli proof` (with `API_KEY`), all go to the enclave. It does not contain
`PACK_SECRET_KEY`: `pack_secret` lives only inside the sealed pack. `inquest replay` re-runs the
pipeline locally from the documents and the returned `pack_secret` and compares the result with the
chain, as before. Default mode (no `ENCLAVE_URL`) is unchanged.

The enclave runs evidence-api's pipeline in-process, so property and collectible packs both work. The
C08 PDF signature trust list (`fixtures/trust/roots.pem`) is part of the code: `code_hash` covers it,
the enclave image ships it (`enclave/Dockerfile`), and no env variable can replace it.

The enclave service answers (same paths and status codes as [docs/evidence-api.md](evidence-api.md) for the
evidence routes):

| Call | Returns |
|---|---|
| `GET {ENCLAVE_URL}/health` | `200 {"ok":true,"status":"ok","code_hash":…}` (local:up checks it, and requires `code_hash` = HEAD) |
| `GET {ENCLAVE_URL}/attestation` | `{pubkey, code_hash, report_data_hex, quote_hex, event_log, measurement_hex (RTMR3, 48 bytes), doc_hash_hex (SHA-256 of the quote), platform: 5, trust_root_fingerprint}` |
| `POST {ENCLAVE_URL}/packs`, `POST /packs/{id}/run`, `GET /packs/{id}/report`, `GET /packs/{id}/proof/{record}` | as the evidence API (`/report` and `/proof` need `x-api-key: API_KEY`) |
| `POST {ENCLAVE_URL}/publish` with body exactly `{"pack_id": "..."}` and `Authorization: Bearer <ENCLAVE_PUBLISH_TOKEN>` | `200 {pack_id, asset_id, attestation, action, signatures}` from the enclave's own report, or `502 {pack_id, action: "error", signatures: [], error}` |

With `ENCLAVE_URL`, `local:up` also:

1. requires the enclave's `code_hash` to equal HEAD and treats `enclave/` as report-producing code;
2. airdrops SOL to the enclave key (it pays attestation rent);
3. calls SAS `ChangeAuthorizedSigners` (tag 3) so the credential's signers are `[publisher, enclave]`;
4. calls `init_config` with `expected_signer` = the enclave key;
5. calls `register_enclave(pubkey, platform, measurement, doc_hash, expires_at)` (default expiry: 30 days)
   and `set_enclave_policy(1, measurement)`;
6. writes `ENCLAVE_URL`, `ENCLAVE_PUBKEY`, `ENCLAVE_RECORD`, `ENCLAVE_PUBLISH_TOKEN`, `ENCLAVE_DATA_DIR` to
   `.localnet/env`.

`local:up` registers the enclave straight from `/attestation`, without `verify-enclave --send` and its
code pin. That trusts the local operator, who runs the simulator, the QE and the enclave on the same
machine; it is a demo convenience, not a verification. `local:demo` first checks that `GET /attestation`
still reports `ENCLAVE_PUBKEY`, then publishes through `POST /publish` and passes the EnclaveRecord as
`remaining_accounts[0]` of `require_verified` (contract §15, check 3b). If `ENCLAVE_URL` in your shell
doesn't match the one the stack was started with, the demo refuses to run. The instruction sequence is
covered in LiteSVM against the real SAS and gate binaries (`scripts/test/litesvm.test.ts`), including the
`EnclaveNotRegistered` and `UntrustedIssuer` failures.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `report-producing code has uncommitted changes` | Commit, or for a throwaway run `INQUEST_ALLOW_DIRTY=1 pnpm local:up` (replay then reports a `code_hash` mismatch, as it should) |
| `something is already serving RPC on http://127.0.0.1:8899` | Another validator is running. Stop it (`pnpm local:down` if it's ours) |
| `port 8000 is in use` | `pnpm local:up -- --api-port 8100` |
| validator never gets healthy | `.localnet/logs/validator.log` |
| evidence API exits | `.localnet/logs/evidence-api.log` (usually the `code_hash` guard) |
