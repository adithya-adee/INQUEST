# Recording the demo

A runbook for the 3-minute video: start order, settings, reset, and the click path. The message the
video has to land: **a verified card can be bought; a forged slab is blocked by a Solana program.**

Two chain modes:

| Mode | `CHAIN_MODE` | Needs | On screen |
|---|---|---|---|
| Simulated | `simulated` (default) | nothing beyond the evidence API | Every on-chain step carries a **Simulated** tag; no transactions are sent. |
| Devnet | `devnet` | the gate deployed and configured, SAS credential + schema, publisher and caller keypairs (see [Devnet settings](#devnet-settings)) | Real transactions; attestation, purchase and failed purchase link to Solana Explorer. |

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

The mode comes from `CHAIN_MODE` in `web/.env.local` (default `simulated`). For devnet, fill in the
block in [Devnet settings](#devnet-settings) first.

**Restart the web server after changing `CHAIN_MODE` or any chain setting.** The chain adapter is
created once per process (the simulated chain lives in memory), so a running server keeps its old mode.

## 4. Reset before each take

Press **Reset demo** (top right, any screen) and confirm.

- Simulated: clears the simulated chain and the session's packs. Every card shows "Not inspected yet".
- Devnet: uploads and publishes the clean pack again for each asset inspected this session, so the
  attestation is fresh and passing. Nothing on chain is deleted. Takes a few seconds per asset.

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
| 0:50 | | Click **Buy share**. | **Purchase allowed by Solana**, `require_verified` passed. Devnet: transaction link. |
| 1:05 | | Select **Forged slab**. Click **Inspect card**. | Same choreography. C03 **Certificate matches** fails in red; the certificate number on the slab is struck through with "Grading certificate says VLG-48213970. Vault receipt says VLG-48213907." |
| 1:20 | | Wait. | **Not verified**. The seal lifts and a **Revoked** mark replaces it. "Attestation revoked. The failed report closed it." |
| 1:35 | | Click **Buy share** (the same button). | A chili **Blocked by Solana** sticker slams onto the button with `AttestationMissing`. Below it: "This card's verification was revoked", the error code (6000) and the gate program. Devnet: **Failed transaction** link to Solana Explorer; open it to show the failed transaction. |
| 2:00 | | Click **Check the evidence** (under the panel). | Auditor screen. |
| 2:05 | Auditor | Leave **C03 Certificate matches**. Click **Check a record**. | Hashes build from the record up to the root. For the forged pack the root is outlined in ink: the record is in this report, which failed, so nothing is on Solana. |
| 2:20 | | Click **Replay pack**. | "Nothing to replay against": the attestation was revoked. |
| 2:30 | | Optional second take for a passing replay: **Reset demo**, inspect **As listed**, open the auditor, **Check a record** (root locks green against Solana), **Replay pack** ("All 7 fields match"). | |
| 2:50 | Collection | Back to the collection. | End on "verified passes, forged gets blocked by Solana". |

The property (`/property/INQ-IN-2026-0001`, linked at the bottom of the collection) runs the same
flow on the real-estate pack; **Tampered owner** is its forgery. Use it only if there is time.

## Devnet settings

In `web/.env.local`, then restart the web server:

```sh
CHAIN_MODE=devnet
RPC_URL=https://api.devnet.solana.com     # mainnet URLs are refused; localhost works for a local validator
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

- **Restart the web server after changing `CHAIN_MODE`** or any chain variable.
- **Never use `INQUEST_ALLOW_DIRTY=1` for recording.**
- **Don't commit while recording.** Replay compares the attested code version with the web server's
  checkout; after a new commit, restart the evidence API with the new `INQUEST_CODE_HASH`.
- **The evidence API must be running first.** If it isn't, the card screen says so and names the
  command to start it.
- In devnet mode, Reset demo and each inspect send transactions; give each a few seconds to confirm.
- Uploaded packs (under "More test packs") can be inspected but not replayed: the server doesn't keep
  their files.
