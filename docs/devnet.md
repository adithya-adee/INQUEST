# INQUEST on Solana devnet

`pnpm devnet:setup` and `pnpm devnet:demo` run the same story as the [local demo](demo.md) on public devnet
with your own keys, and write a README section with Solana Explorer links that anyone can open.

- **You** create, fund and hold the keys. The scripts read key files only from the paths in `ADMIN_KEYPAIR`,
  `PUBLISHER_KEYPAIR` and `CALLER_KEYPAIR` and never print their contents. Keys live outside the repo.
- **Devnet only.** Before anything is sent, every RPC endpoint must report devnet's genesis hash
  (`EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`). Mainnet-beta is always refused, and so is any other
  cluster unless you pass `--allow-cluster <genesis>` (only for a rehearsal against a local validator).
- **Two signer modes.** By default the publisher key signs the attestation (`expected_signer` = publisher,
  enclave mode 0). With [Enclave on devnet](#enclave-on-devnet) the enclave runs on your machine (dstack
  simulator + local Quoting Service) and the devnet gate runs enclave mode 1: it accepts only attestations
  signed by the registered enclave key. `pnpm devnet:setup --publisher-mode` switches back.

## 1. Keys

```sh
mkdir -p ~/.config/inquest
solana-keygen new -o ~/.config/inquest/admin.json       # SAS credential authority, gate Config admin, deployer
solana-keygen new -o ~/.config/inquest/publisher.json   # only authorized SAS signer, pays attestation rent
solana-keygen new -o ~/.config/inquest/caller.json      # plays the integrating app, pays require_verified fees
```

The gate's program ID `J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG` is fixed in the program and the frozen
contract, so the deploy needs **the program keypair whose pubkey is that ID**
(`~/.config/inquest/inquest_gate-keypair.json`). Check it with
`solana-keygen pubkey ~/.config/inquest/inquest_gate-keypair.json`.

## 2. Fund

From <https://faucet.solana.com> (or `solana airdrop 2 <ADDRESS> --url devnet`, which is rate limited):

| Key | Amount | For |
|---|---|---|
| admin | ~3.5 SOL | rent for the 214 KB program (plus the deploy buffer) and fees; ~0.1 SOL after the deploy is enough for setup |
| publisher | ~0.2 SOL | attestation rent (returned on revoke) and fees |
| caller | ~0.1 SOL | `require_verified` fees |

Both scripts print every balance and stop with a "FUND THIS WALLET" line if one is below the minimum
(admin 0.02, publisher 0.02, caller 0.005 SOL).

## 3. Build and deploy the gate

```sh
cargo build-sbf --manifest-path programs/gate/Cargo.toml     # -> target/deploy/inquest_gate.so
solana program deploy target/deploy/inquest_gate.so \
  --program-id ~/.config/inquest/inquest_gate-keypair.json \
  --keypair ~/.config/inquest/admin.json --url devnet
```

The admin key pays for the deploy and becomes the upgrade authority. **Deploy with the same admin key that then
runs `devnet:setup`**: `init_config` only accepts the gate's upgrade authority (contract §7), so nobody else can
initialise the Config before you. Keep the program upgradeable: do **not** pass `--final` (a final program has
no upgrade authority, so `init_config` can never succeed). If another key deployed it, transfer the authority
to the admin key before setup:
`solana program set-upgrade-authority J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG --upgrade-authority <deployer key file> --new-upgrade-authority <ADMIN_KEYPAIR file> --url devnet`.

If the deploy stops halfway (devnet throttling), re-run the same command, or recover the buffer with
`solana program show --buffers --url devnet`.

## 4. Setup

Commit first: the evidence API refuses to start with uncommitted report code, and the attested `code_hash` is
your `HEAD` (run the demo from a pushed commit, ideally `main`, so others can replay it).

```sh
export ADMIN_KEYPAIR=~/.config/inquest/admin.json
export PUBLISHER_KEYPAIR=~/.config/inquest/publisher.json
export CALLER_KEYPAIR=~/.config/inquest/caller.json
# optional: RPC_URL=<your devnet RPC>  RPC_URL_FALLBACK=<another devnet RPC>
pnpm devnet:setup
```

1. Cluster guard on `RPC_URL` (default `https://api.devnet.solana.com`) and `RPC_URL_FALLBACK`.
2. Preflight: the gate is deployed and executable (otherwise it prints the deploy command above), SAS is
   present, balances. If the Config does not exist yet, it also reads the gate's ProgramData and checks that
   its upgrade authority is `ADMIN_KEYPAIR`; if not (another deployer, or `--final`), it stops with the fix
   before sending anything.
3. SAS credential `inquest` (authority = admin, authorized signers = [publisher]) and schema `inquest-asset` v1,
   skipping whatever already exists and matches.
4. Gate `init_config` (signed by the admin = upgrade authority): credential, schema, `expected_signer` = publisher, `max_tier` 3, `required_bitmap` 127,
   `max_age_secs` 90 days. Skipped if the Config exists and matches.
   If it exists but differs (another publisher, another policy), setup stops and lists the
   differences. `pnpm devnet:setup --update` then sends `update_config` (and `set_enclave_policy(0)`, and
   `ChangeAuthorizedSigners` for the credential) with the admin key. If the gate is in enclave mode 1, setup says
   so and points at `--publisher-mode` (back to the publisher key) or `--enclave-url` (keep the enclave); see
   [Enclave on devnet](#enclave-on-devnet). A Config whose admin is another key cannot be
   changed from here. SAS schemas are immutable, so a differing schema is always an error.
5. Writes `.devnet/env` (git-ignored, not secret): `RPC_URL`, `CLUSTER_GENESIS`, program IDs, `SAS_CREDENTIAL`,
   `SAS_SCHEMA`, `GATE_CONFIG` and the three key **paths** (made absolute, `~/` kept, so the file reads the
   same from the repo root and from `web/`). It ends by printing the web UI settings below.

Re-running setup is safe: a second run sends nothing.

### Point the web UI at devnet

The web UI's chain mode reads the same variable names (`RPC_URL`, `SAS_CREDENTIAL`, `SAS_SCHEMA`,
`GATE_PROGRAM_ID`, `PUBLISHER_KEYPAIR`, `CALLER_KEYPAIR`; see `web/.env.example`), so it can read `.devnet/env`
directly. In `web/.env.local`:

```sh
CHAIN_MODE=chain
INQUEST_ENV_FILE=../.devnet/env    # relative to web/; its values override web/.env.local
API_KEY=<your evidence API key>    # not in .devnet/env: the same API_KEY your evidence API runs with
EVIDENCE_API_URL=http://localhost:8000
```

Then start the evidence API and the web server as in the README's web demo quickstart. `RPC_URL` is not
localhost, so the web labels the cluster devnet and links Explorer with `?cluster=devnet`. The publisher key
signs (`PUBLISH_MODE=direct`, the default): devnet runs enclave policy 0, so no `ENCLAVE_RECORD` is needed.
The extra keys in `.devnet/env` (`ADMIN_KEYPAIR`, `CLUSTER_GENESIS`, `GATE_CONFIG`, ...) are ignored by the web.
Every publish and purchase is a real devnet transaction paid by the publisher and caller keys.

## 5. Demo

```sh
pnpm devnet:demo            # key paths and RPC come from the shell, or from .devnet/env
```

It starts the evidence API on `127.0.0.1:8000` (`--api-port` to move it) with a fresh `API_KEY` and
`PACK_SECRET_KEY` generated in memory, runs these steps with an assertion after each, prints an Explorer link
for every transaction, and stops the API when it is done:

| Step | What happens on devnet |
|---|---|
| pass | upload `fixtures/packs/clean` → run (PASS, bitmap 127) → publisher reconcile creates the attestation → `require_verified` paid by the caller succeeds and its `Verified` event matches the report |
| tamper | upload `tampered_owner` → FAIL C02 → publisher revokes (`CloseAttestation`) → `require_verified` sent with `skipPreflight`, so the refusal lands as a failed transaction with `AttestationMissing` (6000) |
| proof | re-publish the PASS report, then `inquest-cli proof --record C:C02 --asset INQ-IN-2026-0001` checks the Merkle path against the `evidence_root` read from the attestation |
| end state | `require_verified` succeeds again; the PASS attestation is left live so the README links resolve |

The publisher step uses the publisher's own reconcile code (report pulled from the API by `pack_id` with the
API key, never from caller-supplied JSON).

Public devnet RPCs throttle: every call retries with backoff on HTTP 429/5xx and network errors, moving to
`RPC_URL_FALLBACK` if set, and transactions are confirmed by polling `getSignatureStatuses` (no websockets).

## 6. README

The demo writes `.devnet/links.md` and prints it: a "Program IDs and addresses (devnet)" table and an "Explorer
links" table. Replace the two placeholder sections at the end of `README.md` with it.

## Enclave on devnet

The enclave runs **locally** (the dstack simulator and the local Quoting Service on `127.0.0.1:8090/8091`, the
enclave service on `127.0.0.1:8787`), and everything on-chain happens on **devnet**: the enclave key is an
authorized signer of the SAS credential and has an `EnclaveRecord`, the gate runs enclave mode 1 with the enclave's
measurement, and the enclave runs the evidence pipeline and signs and publishes the attestations itself
(`POST /publish`, the enclave key pays the fees).

```
fixtures/packs ─► enclave (127.0.0.1:8787): pipeline + sealed storage + Ed25519 key from dstack GetKey
                     │ POST /publish {pack_id}  (Bearer ENCLAVE_PUBLISH_TOKEN)
                     ▼
devnet: SAS attestation signed by the enclave key ─► gate (enclave_mode 1, expected_signer = enclave,
        require_verified + EnclaveRecord as remaining_accounts[0])
```

> **Honest scope.** Locally the quote is re-signed by the INQUEST **local dev root, not Intel**: the checks prove
> that the key, the `code_hash` and the measurement are bound together and that the gate enforces the registered
> enclave, not that real TDX hardware protects the key. On Phala Cloud the same verifier checks against Intel's
> root. The gate itself only checks registration, measurement and expiry (contract §15).

### Keys that must survive: app keys and dev PKI

dstack derives the enclave's Solana signing key (`GetKey("inquest/publisher/v1")`) and its sealed-storage key
(`GetKey("inquest/storage/v1")`) from the simulator's `appkeys.json`
(HKDF-SHA256 over its `k256_key`). Upstream's `sdk/simulator/appkeys.json` is **public**: with it anyone can
re-derive the enclave key (`3uo1GCPb…9g7B`). `devnet:setup` refuses that key, and `simulator.sh start --devnet`
refuses to start without private app keys. The Quoting Service's dev PKI (`ENCLAVE_DEV_PKI_DIR`) is the root the
quote verifies against; if it is regenerated, the root fingerprint changes and setup stops.

Create both once, outside the repo, and back them up (the example paths are suggestions):

```sh
mkdir -p ~/.config/inquest && chmod 700 ~/.config/inquest
pnpm enclave:appkeys --out ~/.config/inquest/enclave-appkeys.json   # mode 0600, never overwrites, prints the enclave pubkey
enclave/scripts/simulator.sh build                                   # once per checkout (~2 min, Docker/OrbStack on macOS)
ENCLAVE_APPKEYS=~/.config/inquest/enclave-appkeys.json ENCLAVE_DEV_PKI_DIR=~/.config/inquest/dev-pki \
  enclave/scripts/simulator.sh start --devnet                        # first start creates the dev PKI in that dir
# back up both (an encrypted disk or password manager; not the repo, not a cloud-synced folder):
cp -p ~/.config/inquest/enclave-appkeys.json <BACKUP_DIR>/
cp -Rp ~/.config/inquest/dev-pki <BACKUP_DIR>/
```

Always start the simulator with the same `ENCLAVE_APPKEYS` and `ENCLAVE_DEV_PKI_DIR`. The enclave key is then the
same on every restart of the simulator or the enclave (it is derived, not stored). Losing the app keys file means
a new enclave key: re-run `pnpm devnet:setup --enclave-url … --rotate`, which removes the old key from the SAS
signers, revokes its `EnclaveRecord` and registers the new one. A new dev PKI needs `--rotate` as well.

To run the same enclave (same app keys and dev PKI) on a Render server instead of your machine, see
[docs/render.md](render.md).

Only one simulator can hold ports 8090/8091. If one is already running from another checkout (for example a
localnet one with the public keys), stop it there first (`enclave/scripts/simulator.sh stop`).

### Pin the code for the demo session

The enclave reports `INQUEST_CODE_HASH` (= `HEAD`; uncommitted report or enclave code is refused) and binds it with
its pubkey into the quote's `report_data`; setup registers that quote (`doc_hash`) and records the `code_hash`.
Run the session from one fixed commit (ideally a pushed `main`, e.g. a dedicated `git worktree`) and don't move
`HEAD` while it lasts. If it moves, `devnet:demo` refuses and `devnet:setup` explains what changed; `--rotate`
re-registers the quote for the new code.

With the simulator the measurement (RTMR3, `f28a1490…affadf`) does **not** change with the code: the simulator
replays a captured TDX quote and patches only `report_data`, so RTMR3 is the same for every commit and every app
key. On Phala Cloud RTMR3 follows the app's compose hash, so a new image is a new measurement; setup then shows
`measurement (RTMR3) changed` and `--rotate` moves the gate policy. Also, the local Quoting Service re-signs on
every start, so `doc_hash` changes on each restart; setup notes it and does not re-register for that alone.

### Commands, in order

Start from a clean checkout of the commit you will demo, with `.devnet/env` from the publisher-mode setup above.

| # | Command | Signs / pays |
|---|---|---|
| 1 | `ENCLAVE_APPKEYS=~/.config/inquest/enclave-appkeys.json ENCLAVE_DEV_PKI_DIR=~/.config/inquest/dev-pki enclave/scripts/simulator.sh start --devnet` | nothing |
| 2 | `pnpm devnet:enclave` (own terminal; foreground) | nothing yet |
| 3 | fund the enclave pubkey it prints (setup prints this command if it is under 0.02 SOL): `solana transfer <ENCLAVE_PUBKEY> 0.1 --from <FUNDER_KEYPAIR> --allow-unfunded-recipient --url devnet` | **funder** (e.g. the admin key); 0.1 SOL covers many publishes |
| 4 | `ADMIN_KEYPAIR=~/.config/inquest/admin.json PUBLISHER_KEYPAIR=~/.config/inquest/publisher.json CALLER_KEYPAIR=~/.config/inquest/caller.json ENCLAVE_DEV_PKI_DIR=~/.config/inquest/dev-pki pnpm devnet:setup --enclave-url http://127.0.0.1:8787` | **admin**: 2 transactions (SAS signers; `register_enclave` + `update_config` + `set_enclave_policy(1)`), about 0.002 SOL record rent |
| 5 | `pnpm devnet:demo` | **enclave key** (publish, revoke, re-publish) and **caller** (`require_verified`) |
| 6 | paste `.devnet/links.md` into the two README sections | |

`pnpm devnet:enclave` is the equivalent of
`bash -c 'set -a; . .devnet/env; . .devnet/enclave-secrets; set +a; DSTACK_SIMULATOR_ENDPOINT=http://127.0.0.1:8090 exec pnpm --filter @inquest/enclave start'`
with only the variables the enclave reads: `RPC_URL` (devnet), `SAS_CREDENTIAL`, `SAS_SCHEMA`, `GATE_PROGRAM_ID`,
`INQUEST_CODE_HASH` (= `HEAD`, refused if report or enclave code is uncommitted), `ENCLAVE_PUBLISH_TOKEN` and
`API_KEY` from `.devnet/enclave-secrets` (created on first use, mode 0600, git-ignored), `ENCLAVE_DATA_DIR`
(`.devnet/enclave-data`, sealed ciphertext only) and `DSTACK_SIMULATOR_ENDPOINT` (default `http://127.0.0.1:8090`).
`ENCLAVE_QE_URL`, `ENCLAVE_PORT`, `ENCLAVE_HOST` and `RPC_WS_URL` pass through from your shell. No key file is
passed to the enclave.

What `devnet:setup --enclave-url <url>` does (`ENCLAVE_URL` works too), stopping before it sends anything if a check fails:

1. `GET /health` (`code_hash` must equal `HEAD`) and `GET /attestation`, then the same quote verification as
   `verify-enclave` against `ENCLAVE_TRUST_ROOTS`, `--trust-roots`, or `$ENCLAVE_DEV_PKI_DIR/root.cert.pem`. It prints
   the pubkey, `code_hash`, measurement, `doc_hash` and the trust root ("local dev root, not Intel"). The code
   measurement is not pinned unless you pass `--expect-rtmr3 <hex>`; later runs compare with what was recorded.
2. Refuses the public simulator key, and compares the enclave with the one recorded last time (`.devnet/env`,
   `.devnet/state.json`): a different pubkey (app keys), trust root (dev PKI), `code_hash` or measurement each
   gets its cause and fix; `--rotate` accepts the change.
3. Balances, including the enclave key (no airdrop on devnet; it prints the `solana transfer` above).
4. SAS credential signers set to exactly `[publisher, enclave]` (idempotent; a replaced enclave key is removed).
5. One gate transaction: `revoke_enclave` for a replaced key (or for this key when its measurement changed or the
   record expires within 7 days, since `register_enclave` refuses an existing record), `register_enclave` (30 days),
   `update_config` with `expected_signer` = enclave, `set_enclave_policy(1, measurement)`. It reads the Config and
   the record back.
6. Writes `.devnet/env` with `INQUEST_SIGNER=enclave`, `ENCLAVE_URL`, `ENCLAVE_PUBKEY`, `ENCLAVE_RECORD`,
   `ENCLAVE_MEASUREMENT`, `ENCLAVE_TRUST_ROOT_FINGERPRINT`, `INQUEST_CODE_HASH`, `ENCLAVE_DATA_DIR` (still no
   secrets) and keeps `.devnet/enclave-secrets`. A second run sends nothing.

`devnet:demo` reads the mode from `.devnet/env`. In enclave mode it starts no evidence API: it checks that the
running enclave is the registered one (pubkey, `code_hash`, measurement, dev root), that its `EnclaveRecord` is live
and that `POST /publish` accepts the token (an empty-body probe; nothing is published), then runs the same steps.
Uploads and `/run` go to the enclave (pipeline inside the TEE), publishes go through `POST /publish`, every
`require_verified` passes the `EnclaveRecord` as `remaining_accounts[0]`, and `inquest-cli proof` reads the proof
from the enclave. The `pass` step replaces the publisher-signed attestation that publisher mode left live: in mode
1 the gate refuses it (`UntrustedIssuer`), so the enclave's reconcile does a `refresh` (SAS `CloseAttestation`
signed by the enclave, which works because the close needs any authorized signer of the credential, then a new
`CreateAttestation`). `links.md` then says the attestations were "signed inside the enclave (local dstack
simulator, dev root)" and lists the enclave key and its `EnclaveRecord`.

Back to the publisher key: `pnpm devnet:setup --publisher-mode` (admin signs `update_config` with `expected_signer`
= publisher + `set_enclave_policy(0)`), then `pnpm devnet:demo`, whose `pass` step re-publishes with the publisher
key. The enclave stays an authorized signer with its record, so `--enclave-url` switches back without
re-registering.

The web UI in enclave mode: `INQUEST_ENV_FILE=../.devnet/env` now also brings `ENCLAVE_URL` and `ENCLAVE_RECORD`;
set `PUBLISH_MODE=enclave`, `EVIDENCE_API_URL=<ENCLAVE_URL>`, and `API_KEY` / `ENCLAVE_PUBLISH_TOKEN` from
`.devnet/enclave-secrets` in `web/.env.local` (setup prints this).

Rehearse it on a local validator first: the [rehearsal](#rehearse-locally) below plus a simulator started with
throwaway app keys (`pnpm enclave:appkeys --out /tmp/inquest-keys/appkeys.json`), `pnpm devnet:enclave`, and
`pnpm devnet:setup --allow-cluster $G --enclave-url http://127.0.0.1:8787`. With a validator on another port, also
export `RPC_WS_URL` for the enclave (its publisher confirms over websockets).

## Rehearse locally

The same scripts run against a local validator with throwaway keys, which is how they are tested:

```sh
mkdir -p /tmp/inquest-keys
for r in admin publisher caller; do solana-keygen new --no-bip39-passphrase -s -o /tmp/inquest-keys/$r.json; done
# The gate is loaded upgradeable with the throwaway admin as upgrade authority (init_config requires it).
solana-test-validator --reset --ledger /tmp/inquest-ledger --bind-address 127.0.0.1 \
  --gossip-port 8901 --dynamic-port-range 8902-9100 \
  --bpf-program 22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG programs/gate/tests/fixtures/sas.so \
  --upgradeable-program J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG target/deploy/inquest_gate.so \
    $(solana-keygen pubkey /tmp/inquest-keys/admin.json) --quiet &
G=$(solana genesis-hash --url http://127.0.0.1:8899)
for r in admin publisher caller; do \
  solana airdrop 5 $(solana-keygen pubkey /tmp/inquest-keys/$r.json) --url http://127.0.0.1:8899; done
export RPC_URL=http://127.0.0.1:8899 ADMIN_KEYPAIR=/tmp/inquest-keys/admin.json \
  PUBLISHER_KEYPAIR=/tmp/inquest-keys/publisher.json CALLER_KEYPAIR=/tmp/inquest-keys/caller.json
pnpm devnet:setup --allow-cluster $G && pnpm devnet:demo --allow-cluster $G
```

Explorer links then use `?cluster=custom&customUrl=…`. Delete `.devnet/` afterwards (or re-run setup against
devnet, which rewrites it).

## Troubleshooting

**The enclave (or another process) hangs at 100% CPU and stops answering, even `/health`.** Fixed: every
process entry now calls `forceHttp1()` (`publisher/src/http1.ts`) first. The cause was Node 26's built-in
fetch (bundled undici 8.x), which negotiates HTTP/2 with HTTPS RPC endpoints (`api.devnet.solana.com`, Helius)
and could busy-loop writing to a closing HTTP/2 session (`Http2Session::SendPendingData` in a `sample`), growing
to GBs of RSS. Node 22's fetch never used HTTP/2, so only Node 26 was affected. To confirm a process stays on
HTTP/1.1, run it with `NODE_DEBUG=http2`: it should print no `HTTP2` lines. A new entry point must call
`forceHttp1()` before any RPC client (`publisher/test/http1-entries.test.ts` enforces it).
