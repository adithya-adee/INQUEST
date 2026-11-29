# Recording the demo

A runbook for the 3-minute video: start order, settings, the click path with what to say, and reset.
The message the video has to land: **INQUEST stamps verified assets on Solana; an app that calls
`require_verified` refuses everything else.** A verified card can be bought; a forged slab is blocked by
a Solana program.

The video is recorded on **`/demo`** (the Demo view): the issuer's **INQUEST Console** on the left and
**Tidemark**, a partner marketplace, on the right. Both are real pages of the same web server, so the
marketplace's badge updates the moment the Console publishes. The **Auditor** (`/audit`) closes the
video. Who does what:

| Who | Pane / page | Does |
|---|---|---|
| Issuer | Console (left) | uploads the evidence pack, reads the report, presses **Publish to Solana** |
| Integrating app | Tidemark (right) | reads the stamp and sends `require_verified` on **Buy share**; never uploads |
| Auditor | `/audit/<assetId>` | checks a record's Merkle proof against the root on Solana, replays the pack |

## 1. Prerequisites

Record against real transactions with the enclave signing: either a **local stack** or **devnet**, both
in enclave mode. The web server is the same in both; only `web/.env.local` differs. For a rehearsal with
no chain at all, the README's [simulated quickstart](../README.md#quickstart-simulated-mode-no-keys) runs the
same click path with every on-chain step labelled **Simulated**.

**Commit first.** The enclave refuses to start with uncommitted report or enclave code, and replay on the
Auditor compares the attested `code_hash` with `HEAD`. Don't commit while recording.

### A. Local stack, enclave mode

Details and expected output: [demo.md, Enclave mode](demo.md#enclave-mode-enclave_url-pipeline-and-signer-inside-the-tee).

```sh
enclave/scripts/simulator.sh start                         # dstack simulator + local Quoting Service (8090/8091)
# terminal A: enclave with any env, so local:up can read its /attestation
INQUEST_CODE_HASH=$(git rev-parse HEAD) DSTACK_SIMULATOR_ENDPOINT=http://127.0.0.1:8090 pnpm --filter @inquest/enclave start
# terminal B: validator + SAS + gate (enclave mode 1) + .localnet/env
ENCLAVE_URL=http://127.0.0.1:8787 pnpm local:up
# terminal A: stop the enclave, restart it with the stack's env
bash -c 'set -a; . .localnet/env; set +a; DSTACK_SIMULATOR_ENDPOINT=http://127.0.0.1:8090 exec pnpm --filter @inquest/enclave start'
```

`web/.env.local`:

```sh
CHAIN_MODE=chain
PUBLISH_MODE=enclave
INQUEST_ENV_FILE=../.localnet/env   # RPC_URL, SAS, gate, keys, API_KEY, EVIDENCE_API_URL (= ENCLAVE_URL),
                                    # ENCLAVE_URL, ENCLAVE_PUBLISH_TOKEN, ENCLAVE_RECORD
```

Seal: `LOCALNET`. Explorer links use `cluster=custom&customUrl=http://127.0.0.1:8899`. Every
`local:up` regenerates keys and the API key: restart the web server after it.

### B. Devnet, enclave mode

Details: [devnet.md, Enclave on devnet](devnet.md#enclave-on-devnet). The devnet gate
`J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG` runs enclave mode 1 and accepts only stamps signed by the
registered enclave key `AZQKmGd7HPSZc6acV7xJFnUfXJBnr1feJLUyxTzgurKq` (EnclaveRecord
`EXvAYQwnMQxfqDjRL9axAs8k8ZCCxLGU3QA1dy1igzc4`). The enclave runs on your machine: the dstack simulator
with private app keys, quotes signed by the local dev root, not Intel hardware.

```sh
ENCLAVE_APPKEYS=~/.config/inquest/enclave-appkeys.json ENCLAVE_DEV_PKI_DIR=~/.config/inquest/dev-pki \
  enclave/scripts/simulator.sh start --devnet
pnpm devnet:enclave                 # own terminal, foreground; reads .devnet/env + .devnet/enclave-secrets
# optional check, sends nothing when the registered enclave is current:
ADMIN_KEYPAIR=… PUBLISHER_KEYPAIR=… CALLER_KEYPAIR=… ENCLAVE_DEV_PKI_DIR=~/.config/inquest/dev-pki \
  pnpm devnet:setup --enclave-url http://127.0.0.1:8787
```

`web/.env.local` (`devnet:setup` prints these):

```sh
CHAIN_MODE=chain
PUBLISH_MODE=enclave
INQUEST_ENV_FILE=../.devnet/env            # RPC_URL, SAS, gate, CALLER_KEYPAIR, ENCLAVE_URL, ENCLAVE_RECORD
EVIDENCE_API_URL=http://127.0.0.1:8787     # = ENCLAVE_URL: uploads and /run go to the enclave
API_KEY=<API_KEY from .devnet/enclave-secrets>
ENCLAVE_PUBLISH_TOKEN=<ENCLAVE_PUBLISH_TOKEN from .devnet/enclave-secrets>
```

Seal: `DEVNET`. Explorer links use `cluster=devnet`. The enclave key pays for stamps, the caller key for
`require_verified`; keep both funded (devnet.md, step 3). See the [RPC tip](#devnet-rpc-use-a-dedicated-endpoint).

### Start the web server

```sh
pnpm --filter @inquest/web dev       # http://localhost:3100
```

For the take itself, a production build avoids the first-click compile:
`pnpm --filter @inquest/web build && pnpm --filter @inquest/web start` (same port). **Restart the web server
after changing `web/.env.local`**: the chain adapter is created once per process.

Open http://localhost:3100/demo in a window **1440 px wide** (or 1920 px at 125% zoom). Keep
`samples/` open in Finder or a file manager next to it, to drag zips from.

## 2. Click path (about 3 minutes)

Each beat names what to do, what must be on screen before moving on, and a line to say.

| Time | Do | Expect | Say |
|---|---|---|---|
| 0:00 | Nothing yet. | Console: "No pack inspected yet." Tidemark: the Cindermaw listing, its badge, **Buy share**, "How this app uses INQUEST". | "INQUEST is a verification layer, like a certificate authority for real-world assets. Left, the issuer's Console. Right, Tidemark: someone else's marketplace that only asks Solana." |
| 0:15 | Console: click **Inspect a pack**, then drag `samples/cindermaw-clean.zip` onto **Drop a pack (.zip) here, or choose a file** in the dialog. The dialog closes and the inspection starts at once. | The pack's file name in the Console; "Uploading…", "Reading documents…"; the scan line steps down the slab and the seven checks pass one by one; "Checked in N ms. Results paced for viewing." | "The issuer uploads the evidence pack: seven documents and a manifest. The enclave checks that they agree with each other." |
| 0:35 | Wait for the verdict, then click **Publish to Solana**. | **Verified**, NAV $48,000.00, $120.00 per share, evidence tier 3. Then "Stamp created on Solana" (or "Stamp refreshed on Solana" if one was live) with the attestation and **Transaction** links, and "Signed by the enclave." The seal presses onto the slab; Tidemark's badge turns **Verified by INQUEST, tier 3**, "Stamp read from Solana. Valid until …". | "Publishing is the issuer's decision. The enclave signs a time-limited stamp and puts it on Solana." |
| 0:55 | Tidemark: click **Buy share**. | **Purchase allowed by Solana**, "`require_verified` passed for INQ-CL-2026-0001.", "You own 1 share", a **Transaction** link. | "Tidemark added one instruction to its checkout, `require_verified`. The stamp is valid, so the sale goes through." |
| 1:10 | Console: click **Inspect another pack**, drag `samples/cindermaw-forged-slab.zip` into the dialog. | C03 **Certificate matches** fails in red; on the slab the certificate number is struck through: "Grading certificate says VLG-48213970. Vault receipt says VLG-48213907." **Not verified**. | "Now a forged slab: the grading certificate doesn't match the vault receipt. Two digits swapped, and the check catches it." |
| 1:30 | Click **Publish to Solana**. | "Publishing this FAIL revokes the current stamp, so apps refuse the asset." then "Stamp revoked. The failed report closed it." with a **Transaction** link. The seal peels off and **Revoked** replaces it; Tidemark's badge turns **Verification revoked**. | "The issuer publishes the failed result, and the stamp is revoked on Solana." |
| 1:45 | Tidemark: click **Buy share** again. | The **Blocked by Solana** sticker slams onto the button with `AttestationMissing`; "This card's verification was revoked"; "refused it with `AttestationMissing` (6000)"; the gate program; a **Failed transaction** link. Open it on Solana Explorer. | "Same button, same call. Solana refuses the whole transaction. Tidemark never looked at a document." |
| 2:10 | Console: **Inspect another pack**, **Use** next to Cindermaw **As listed**, then **Publish to Solana**, then **Check the evidence**. | The stamp is back ("Stamp created on Solana") and Tidemark's badge is verified again. **Check the evidence** opens the Auditor (`/audit/INQ-CL-2026-0001`) in the full window. | "You don't have to trust us. Anyone can check the evidence against the chain." |
| 2:20 | Auditor: leave record **C03 Certificate matches**, click **Check a record**. | Hashes link up level by level from the record to the root; "Matches the evidence root on Solana". "Every hash above was computed in this browser." | "One record, proven against the root that's on Solana, computed right here in the browser." |
| 2:35 | Click **Replay pack**. | **All 7 fields match**, "Compared with: …", with the attested and replayed values side by side. | "And an auditor can replay the whole verification from the documents and get the same seven fields." |
| 2:50 | Back to `/demo`. | | "Verified passes. Forged gets blocked, by Solana." |

Optional, if there is time: check a record on the forged pack instead (inspect it, publish, **Check the
evidence**): the root is outlined, "The record is in this report. The report failed, so its root is not on
Solana.", and **Replay pack** says "Nothing to replay against: …".

The `/audit` index lists every asset with a pack inspected this session. Tidemark also lists Pebblewhisk
and a property (`/market/INQ-IN-2026-0001`, **Buy unit**); `samples/property-*.zip` drive the property
the same way. Use them only if there is time.

**Issuer signatures (C08).** A report from a signed pack (`property-signed-*.zip`) has an eighth row,
**Issuer signatures**: Passed, Failed, or a neutral **Needs review**. Unsigned packs, which includes every
card, show seven rows. Any check in `manual_review` reads **Needs review**, never Failed.

## 3. Reset before each take

Click **Reset demo** (top right of `/demo`, and of the Console and Auditor pages) and confirm.

- Chain (local stack or devnet): inspects and publishes the clean sample again for each listed asset
  inspected since the web server started, so each take starts with a fresh, passing stamp and Tidemark
  shows **Verified by INQUEST**. Nothing on chain is deleted. With `PUBLISH_MODE=enclave` the republish
  goes through the enclave too. A few seconds per asset.
- Simulated: clears the simulated chain and the session's packs. Restarting the web server does the same.

The stamp on chain outlives the web server: after a restart, Tidemark shows whatever was last published,
and the first clean publish reads "Stamp refreshed on Solana" or "Stamp already current" instead of
"Stamp created on Solana". To open a take on **Verification revoked**, publish the forged slab first.

## Devnet RPC: use a dedicated endpoint

The public `https://api.devnet.solana.com` answers HTTP 429 (rate limited) under demo load: each publish
and purchase sends several requests, and every open Tidemark listing re-reads the stamp every 5 seconds. A
429 mid-take shows as an error on the Console or the listing. For recordings, use a dedicated devnet RPC
URL (any provider's devnet endpoint).

`.devnet/env` overrides `web/.env.local`, and the enclave reads its RPC from the same file, so put the URL
there through setup (it checks the URL is devnet and sends nothing else if setup is current):

```sh
RPC_URL=https://<your devnet RPC> ADMIN_KEYPAIR=… PUBLISHER_KEYPAIR=… CALLER_KEYPAIR=… \
  ENCLAVE_DEV_PKI_DIR=~/.config/inquest/dev-pki pnpm devnet:setup --enclave-url http://127.0.0.1:8787
```

Then restart `pnpm devnet:enclave` and the web server. Close other tabs on Tidemark while recording.

## Reference

Chain modes (`CHAIN_MODE` in `web/.env.local`):

| Mode | `CHAIN_MODE` | On screen |
|---|---|---|
| Simulated | `simulated` (default) | Every on-chain step carries a **Simulated** tag; no transactions are sent. Seal: `SIMULATED`. |
| Local stack | `chain`, `RPC_URL` on this machine | Real transactions on a local validator. Seal: `LOCALNET`. |
| Devnet | `chain`, devnet `RPC_URL` | Real transactions. Seal: `DEVNET`. |

`CHAIN_MODE=devnet` was renamed to `chain`; the old value is refused with a hint. `RPC_URL` alone decides
localnet or devnet. Mainnet is refused.

Publishing (`PUBLISH_MODE`, chain mode only):

- `enclave`: the web server sends `POST {ENCLAVE_URL}/publish {"pack_id": "..."}` with
  `Authorization: Bearer <ENCLAVE_PUBLISH_TOKEN>`; the enclave signs from its own stored report. The token
  stays on the server; `PUBLISHER_KEYPAIR` is not loaded. The enclave pulls the report from its own store,
  so `EVIDENCE_API_URL` must be the enclave.
- `direct` (default): this web server pulls the report and signs with `PUBLISHER_KEYPAIR`. Against a gate in
  enclave mode 1 (devnet now, or a local stack started with `ENCLAVE_URL`) a direct publish succeeds but
  purchases fail with `UntrustedIssuer`, as they should. There is no automatic fallback from enclave to
  direct.
- Buy reads the gate's Config: with enclave mode 1 it passes the EnclaveRecord as `remaining_accounts[0]`
  of `require_verified`. Purchases are sent with `skipPreflight`, so a refused purchase lands on chain as a
  failed transaction with a signature.

## Gotchas

- **Restart the web server** after changing `web/.env.local`, after every `pnpm local:up`, and after
  changing `.devnet/env`.
- **Never use `INQUEST_ALLOW_DIRTY=1` for recording**: replay would show "Code version: Differs".
- **Don't commit while recording.** The enclave reports the commit it started at; replay compares it with
  the web server's checkout.
- **The enclave (or, in simulated mode, the evidence API) must be running first.** If it isn't, the
  Console says so when you inspect.
- Drag one zip at a time onto the drop zone in the **Inspect a pack** dialog; it takes `manifest.json`
  and the PDFs at the top level, up to 20 MB (4 MB on Vercel; `MAX_UPLOAD_MB` sets it). If the server
  rejects it, the dialog reopens with why.
- **Demo state** (latest pack per asset, last publish) lives on the enclave when `PUBLISH_MODE=enclave` and
  `EVIDENCE_API_URL` is the enclave (`STATE_STORE=backend`), so a web restart keeps it; otherwise it is in
  the web server's memory and a restart clears it. Hosting the web on Vercel: [docs/vercel.md](vercel.md).
- In chain mode, Publish, Buy and Reset demo each send transactions; give each a few seconds to confirm.
