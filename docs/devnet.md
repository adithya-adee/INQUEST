# INQUEST on Solana devnet

`pnpm devnet:setup` and `pnpm devnet:demo` run the same story as the [local demo](demo.md) on public devnet
with your own keys, and write a README section with Solana Explorer links that anyone can open.

- **You** create, fund and hold the keys. The scripts read key files only from the paths in `ADMIN_KEYPAIR`,
  `PUBLISHER_KEYPAIR` and `CALLER_KEYPAIR` and never print their contents. Keys live outside the repo.
- **Devnet only.** Before anything is sent, every RPC endpoint must report devnet's genesis hash
  (`EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`). Mainnet-beta is always refused, and so is any other
  cluster unless you pass `--allow-cluster <genesis>` (only for a rehearsal against a local validator).
- **Publisher key, not the enclave.** On devnet the attestation is signed by the publisher key
  (`expected_signer` = publisher, enclave mode 0). The enclave signer demo stays on localnet (`docs/demo.md`).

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
   If it exists but differs (another publisher, another policy, enclave mode on), setup stops and lists the
   differences. `pnpm devnet:setup --update` then sends `update_config` (and `set_enclave_policy(0)`, and
   `ChangeAuthorizedSigners` for the credential) with the admin key. A Config whose admin is another key cannot be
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
