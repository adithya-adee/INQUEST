# Recording the demo

A runbook for the 3-minute video: start order, settings, reset, and the click path. The message the
video has to land: **a verified card can be bought; a forged slab is blocked by a Solana program.**

Chain modes (`CHAIN_MODE` in `web/.env.local`):

| Mode | `CHAIN_MODE` | Needs | On screen |
|---|---|---|---|
| Simulated | `simulated` (default) | nothing beyond the evidence API | Every on-chain step carries a **Simulated** tag; no transactions are sent. Seal: `SIMULATED`. |
| Local stack | `chain`, `RPC_URL` on this machine | `pnpm local:up` (see [Local stack](#local-stack-pnpm-localup)) | Real transactions on a local validator. Seal: `LOCALNET`. Explorer links use the custom-cluster URL. |
| Devnet | `chain`, devnet `RPC_URL` | the gate deployed and configured, SAS credential + schema, publisher and caller keypairs (see [Chain settings](#chain-settings)) | Real transactions. Seal: `DEVNET`. Explorer links use `cluster=devnet`. |

`CHAIN_MODE=devnet` was renamed to `chain`; the old value is refused with a hint. `RPC_URL` alone decides
localnet or devnet. Mainnet is refused.

Publishing in chain mode (`PUBLISH_MODE`):

| `PUBLISH_MODE` | Who signs the attestation |
|---|---|
| `direct` (default) | This web server pulls the report and signs with `PUBLISHER_KEYPAIR`. |
| `enclave` | The web server sends `POST {ENCLAVE_URL}/publish {"pack_id"}` with `Authorization: Bearer <ENCLAVE_PUBLISH_TOKEN>`; the enclave pulls the report and signs with its own key. The token stays on the server. See [Enclave publish](#enclave-publish). |

## 1. Prepare (once per recording session)

```sh
git status                 # must be clean: no uncommitted changes to evidence-api/, packages/core/,
                           # package.json, pnpm-lock.yaml, pnpm-workspace.yaml or tsconfig.base.json
pnpm install
cp .env.example .env                   # evidence API: set API_KEY and PACK_SECRET_KEY
cp web/.env.example web/.env.local     # web server: set API_KEY to the same value
```

`.env` (repo root) is read by the evidence API; `web/.env.local` by the web server. They share one
value, `API_KEY`. Neither file is committed.

## 2. Start the evidence API (from a clean commit)

```sh
# bash
export INQUEST_CODE_HASH=$(git rev-parse HEAD)
pnpm --filter @inquest/evidence-api start          # http://localhost:8000
```

```powershell
# PowerShell
$env:INQUEST_CODE_HASH = git rev-parse HEAD
pnpm --filter @inquest/evidence-api start
```

It refuses to start if the code hash isn't `HEAD` or report-producing code has uncommitted changes.
**Never set `INQUEST_ALLOW_DIRTY=1` for a recording**: reports would claim a commit that isn't the
code running, and replay on the auditor screen would show "Code version: Differs".

Check it: `curl http://localhost:8000/health` returns `{"status":"ok","code_hash":"<HEAD>"}`.

## 3. Start the web server

Use a production build for recording, so the first click doesn't wait for a dev compile.

```sh
pnpm --filter @inquest/web build
pnpm --filter @inquest/web start                    # http://localhost:3100
```

The mode comes from `CHAIN_MODE` in `web/.env.local` (default `simulated`). For the local stack, see
[Local stack](#local-stack-pnpm-localup); for devnet, fill in [Chain settings](#chain-settings) first.

**Restart the web server after changing `CHAIN_MODE`, `PUBLISH_MODE` or any chain setting, and after
every `pnpm local:up`.** The chain adapter is created once per process (the simulated chain lives in
memory), so a running server keeps its old mode and settings.

## 4. Reset before each take

Press **Reset demo** (top right, any screen) and confirm.

- Simulated: clears the simulated chain and the session's packs. Every card shows "Not inspected yet".
- Chain (localnet or devnet): uploads and publishes the clean pack again for each asset inspected this
  session, so the attestation is fresh and passing. Nothing on chain is deleted. Takes a few seconds per
  asset. With `PUBLISH_MODE=enclave` the republish goes through the enclave too.

Restarting the web server also resets simulated mode.

## 5. Click path (about 3 minutes)

Record at 1440×900 (or 1920×1080 at 125% zoom). Each step names what to click and what should be on
screen before moving on.

| Time | Screen | Do | Expect |
|---|---|---|---|
| 0:00 | Collection `/` | Move the pointer over Cindermaw. | The holo foil follows the pointer. Both cards "Not inspected yet". |
| 0:15 | | Click **Inspect card** under Cindermaw. | Card screen; seven checks listed as "Not checked". |
| 0:25 | Card | Leave **As listed** selected. Click **Inspect card**. | The scan line steps down the slab; checks pass one by one (350 ms each); "Checked in N ms" shows the API's real time. |
| 0:35 | | Wait. | **Verified**, NAV $48,000.00, $120.00 per share, tier 3. The seal presses onto the slab. "Attestation created" under On Solana. |
| 0:50 | | Click **Buy share**. | **Purchase allowed by Solana**, `require_verified` passed. Chain mode: transaction link. |
| 1:05 | | Select **Forged slab**. Click **Inspect card**. | Same choreography. C03 **Certificate matches** fails in red; the certificate number on the slab is struck through with "Grading certificate says VLG-48213970. Vault receipt says VLG-48213907." |
| 1:20 | | Wait. | **Not verified**. The seal lifts and a **Revoked** mark replaces it. "Attestation revoked. The failed report closed it." |
| 1:35 | | Click **Buy share** (the same button). | A chili **Blocked by Solana** sticker slams onto the button with `AttestationMissing`. Below it: "This card's verification was revoked", the error code (6000) and the gate program. Chain mode: **Failed transaction** link to Solana Explorer; open it to show the failed transaction. |
| 2:00 | | Click **Check the evidence** (under the panel). | Auditor screen. |
| 2:05 | Auditor | Leave **C03 Certificate matches**. Click **Check a record**. | Hashes build from the record up to the root. For the forged pack the root is outlined in ink: the record is in this report, which failed, so nothing is on Solana. |
| 2:20 | | Click **Replay pack**. | "Nothing to replay against": the attestation was revoked. |
| 2:30 | | Optional second take for a passing replay: **Reset demo**, inspect **As listed**, open the auditor, **Check a record** (root locks green against Solana), **Replay pack** ("All 7 fields match"). | |
| 2:50 | Collection | Back to the collection. | End on "verified passes, forged gets blocked by Solana". |

The property (`/property/INQ-IN-2026-0001`, linked at the bottom of the collection) runs the same
flow on the real-estate pack; **Tampered owner** is its forgery. Use it only if there is time.

**Issuer signatures (C08).** When a report carries check C08 (PDF signatures, from a signed pack), the
check list shows an eighth row, **Issuer signatures**, with its own status: Passed, Failed, or a neutral
**Needs review** (some of the documents signed, all validly). Reports for unsigned packs, which includes
every listed card, have no C08 and show no extra row. Any check in `manual_review` reads **Needs
review**, never Failed.

## Local stack (`pnpm local:up`)

`pnpm local:up` (see [demo.md](demo.md)) starts a validator on `http://127.0.0.1:8899` with SAS and the
gate, the evidence API, and writes every setting to `.localnet/env`. Point the web server at that file
instead of copying values:

```sh
pnpm local:up
# web/.env.local
CHAIN_MODE=chain
INQUEST_ENV_FILE=../.localnet/env       # relative to web/
# then (re)start the web server
pnpm --filter @inquest/web build && pnpm --filter @inquest/web start
```

The file's values override `web/.env.local` and the shell: `RPC_URL`, `SAS_CREDENTIAL`, `SAS_SCHEMA`,
`GATE_PROGRAM_ID`, `PUBLISHER_KEYPAIR`, `CALLER_KEYPAIR`, `API_KEY`, `EVIDENCE_API_URL` (and the enclave
values below). Skip step 2 above: `local:up` already runs the evidence API at `HEAD`. Restart the web
server after every `local:up`, which regenerates keys, addresses and the API key.

The seal reads `LOCALNET`, and transaction and address links open Solana Explorer with
`cluster=custom&customUrl=http://127.0.0.1:8899`.

## Enclave publish

With the stack started with an enclave (`ENCLAVE_URL=http://127.0.0.1:8787 pnpm local:up`, then the
enclave restarted with `.localnet/env`; see [demo.md, Enclave signer](demo.md#enclave-signer-enclave_url)):

```sh
# web/.env.local
CHAIN_MODE=chain
PUBLISH_MODE=enclave
INQUEST_ENV_FILE=../.localnet/env   # supplies ENCLAVE_URL, ENCLAVE_PUBLISH_TOKEN, ENCLAVE_RECORD
```

- Inspect and Reset demo publish with `POST {ENCLAVE_URL}/publish {"pack_id": "..."}` and
  `Authorization: Bearer <ENCLAVE_PUBLISH_TOKEN>`, from the web server only. The browser never sees the
  token. `PUBLISHER_KEYPAIR` is not loaded.
- The enclave pulls the report for that pack from its own `EVIDENCE_API_URL`, so the web server and the
  enclave must use the same evidence API (both read it from `.localnet/env`).
- Purchases pass `ENCLAVE_RECORD` as `remaining_accounts[0]` of `require_verified`, which an
  enclave-policy gate requires.
- Errors are shown on the card screen: a refused token (401), the enclave's own error line (502), or an
  enclave that isn't running.
- `PUBLISH_MODE=direct` is the fallback. It stays the default and needs no enclave. Against a stack whose
  gate trusts only the enclave signer, a direct publish succeeds but purchases fail with
  `UntrustedIssuer`, as they should. There is no automatic fallback from enclave to direct: that would
  sign with the operator's key exactly when the enclave is meant to be the signer.

## Chain settings

For devnet (or any validator not started by `local:up`), in `web/.env.local`, then restart the web
server:

```sh
CHAIN_MODE=chain
RPC_URL=https://api.devnet.solana.com     # mainnet URLs are refused; localhost/127.0.0.1 is localnet
SAS_CREDENTIAL=<from pnpm setup-sas>
SAS_SCHEMA=<from pnpm setup-sas>
GATE_PROGRAM_ID=J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG
PUBLISHER_KEYPAIR=~/.config/inquest/publisher.json  # the credential's authorized signer, funded
CALLER_KEYPAIR=~/.config/inquest/caller.json        # pays for the buyer's require_verified, funded
```

The gate needs `init_config` with `max_tier >= 3`, `required_bitmap = 127` and a `max_age_secs` that
covers the fixtures' `as_of` (2026-11-28). Purchases are sent with `skipPreflight`, so a refused
purchase lands on chain as a failed transaction with a signature.

## Gotchas

- **Restart the web server after changing `CHAIN_MODE`, `PUBLISH_MODE`** or any chain variable, and
  after every `pnpm local:up`.
- **Never use `INQUEST_ALLOW_DIRTY=1` for recording.**
- **Don't commit while recording.** Replay compares the attested code version with the web server's
  checkout; after a new commit, restart the evidence API with the new `INQUEST_CODE_HASH`.
- **The evidence API must be running first.** If it isn't, the card screen says so and names the
  command to start it.
- In chain mode, Reset demo and each inspect send transactions; give each a few seconds to confirm.
- Uploaded packs (under "More test packs") can be inspected but not replayed: the server doesn't keep
  their files.
