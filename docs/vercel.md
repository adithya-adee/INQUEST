# Hosting the web app on Vercel

The web app (`web/`, Next.js 16) runs on Vercel. The backend, the enclave service (evidence pipeline,
sealed pack storage, signer), runs on Render. The browser only talks to the Vercel app. The Vercel
functions call the backend server to server, with keys the browser never sees.

```
browser ──HTTPS──► Vercel (web/: pages + /api/*) ──HTTPS, x-api-key / Bearer──► Render (enclave)
                         │                                                     packs, reports, proofs,
                         └──HTTPS──► Solana devnet RPC (read, require_verified)  asset index, /publish
```

## How it works without server memory

Each request can land on a different, short-lived Vercel instance, so the web keeps no state of its own.
With `PUBLISH_MODE=enclave` and `EVIDENCE_API_URL` = `ENCLAVE_URL`, the state store is `backend`
(`STATE_STORE`, see `web/.env.example`):

- **Inspect** uploads the pack (`POST /packs`), runs it (`POST /packs/{id}/run`) and records it as the
  asset's latest pack on the enclave (`PUT /assets/{asset_id}/latest`, with the API key).
- **Console, Auditor, Status** list the latest pack per asset from `GET /assets/latest`.
- **Publish** goes to the enclave's `POST /publish`. The enclave records each publish itself, so
  "revoked" vs "never published" comes from the enclave, and the stamp comes from the chain.
- **Audit and Replay** fetch the report (`GET /packs/{id}/report`) and the pack's files and
  `pack_secret` (`GET /packs/{id}/bundle`) from the enclave when they need them. `pack_secret` stays in
  the Vercel function and is never sent to the browser.

The enclave's routes are listed in `enclave/README.md` (HTTP contract). No CORS setup is needed: no
browser calls the backend directly.

## Vercel project settings

Import the public GitHub repository (Add New > Project > Import Git Repository), then set:

| Setting | Value |
|---|---|
| Framework Preset | Next.js |
| Root Directory | `web` |
| Include files outside the root directory in the Build Step | On (`web` builds against `packages/core`, `publisher`, `cli` and `evidence-api`, and bundles `samples/` and `fixtures/trust/`) |
| Install Command | `cd .. && pnpm install --frozen-lockfile` (one install for the whole pnpm workspace) |
| Build Command | `pnpm build` (runs `next build --webpack`; the default `next build` uses Turbopack, which can't resolve the workspace packages' `.js` specifiers) |
| Output Directory | default (`.next`) |
| Node.js Version | 26.x. `engines.node` is `>=22`, which Vercel maps to its latest major (26.x) whatever the dropdown says. The repo is tested on 26; `web/instrumentation.ts` forces fetch to HTTP/1.1 there (`@inquest/publisher/http1`, bundled into the server build with undici). |
| Fluid compute | On (the default for new projects). It allows up to 300 s per function on Hobby; Publish is set to 180 s and Reset demo to 300 s. Without it Hobby functions are capped at 60 s, below what Publish and Reset demo are set to. |
| `vercel.json` | Not needed |

pnpm: the lockfile is pnpm 9 (`packageManager: pnpm@9.15.0`). Vercel picks pnpm 9 from the lockfile. To
pin the exact version, set `ENABLE_EXPERIMENTAL_COREPACK=1`.

Function limits the app is set up for:

| Route | `maxDuration` | Why |
|---|---|---|
| `POST /api/console/inspect` | 60 s | upload + run on the backend (allow for a cold Render instance) |
| `POST /api/publish` | 180 s | the enclave waits up to 120 s for confirmations |
| `POST /api/buy` | 60 s | one `require_verified`, confirmed within 45 s |
| `POST /api/replay` | 60 s | fetch the pack, re-run the pipeline, read the attestation |
| `POST /api/reset` | 300 s | inspects and republishes each inspected asset |

Uploads: a Vercel function takes a request body of about 4.5 MB, so the Console accepts zips up to
**4 MB** when `VERCEL` is set (Vercel sets it), and says so on the drop zone and in the error. Set
`MAX_UPLOAD_MB` to change it (at most 20). The sample packs are about 15 KB each.

## Environment variables

Set these under Project Settings > Environment Variables (Production, and Preview if you use it). Mark
the secrets as **Sensitive**. No env file is read; `INQUEST_ENV_FILE` must not be set.

| Variable | Value | Secret |
|---|---|---|
| `CHAIN_MODE` | `chain` | |
| `PUBLISH_MODE` | `enclave` | |
| `RPC_URL` | A devnet RPC URL. A dedicated endpoint is better than `https://api.devnet.solana.com` (see docs/web-demo.md, "Devnet RPC"). Mainnet is refused. | Yes, if the URL carries an API key |
| `GATE_PROGRAM_ID` | The gate's program ID (`.devnet/env`) | |
| `SAS_CREDENTIAL` | The SAS credential address (`.devnet/env`) | |
| `SAS_SCHEMA` | The SAS schema address (`.devnet/env`) | |
| `ENCLAVE_URL` | The Render service's URL, e.g. `https://<service>.onrender.com` (no trailing path) | |
| `EVIDENCE_API_URL` | The same URL as `ENCLAVE_URL`: the enclave serves the evidence API routes | |
| `API_KEY` | The enclave's `API_KEY` (for `/report`, `/proof`, `/assets`, `/bundle`) | Yes |
| `ENCLAVE_PUBLISH_TOKEN` | The enclave's `ENCLAVE_PUBLISH_TOKEN` (bearer for `/publish`) | Yes |
| `CALLER_KEYPAIR_JSON` | The buyer's keypair as the 64-number JSON array a Solana keypair file holds. It pays for `require_verified`. **Use a devnet-only, low-value key made for this**, funded with a little devnet SOL; never a key that holds anything. | Yes |
| `ENCLAVE_RECORD` | Optional. The enclave's EnclaveRecord address, used only when the gate's Config can't be read | |
| `ENCLAVE_PUBKEY` | Optional. The enclave key the Console expects `/attestation` to report | |
| `STATE_STORE` | Optional. `backend` (the default with the settings above); set it to make it explicit | |
| `MAX_UPLOAD_MB` | Optional. Default 4 on Vercel | |

Not needed on Vercel: `PUBLISHER_KEYPAIR` / `PUBLISHER_KEYPAIR_JSON` (the enclave signs attestations),
`CALLER_KEYPAIR` (a file path; `CALLER_KEYPAIR_JSON` takes precedence), `INQUEST_ENV_FILE`,
`INQUEST_REPO_ROOT`. Vercel sets `VERCEL` and `VERCEL_GIT_COMMIT_SHA` itself.

The API key and the publish token are compared on the backend; they reach only the Vercel functions.
No route returns them, `pack_secret`, or a keypair to the browser.

## The Render backend

The Render service runs the enclave (`enclave/`); its setup is in [docs/render.md](render.md). For the web it must:

- be reachable over HTTPS at `ENCLAVE_URL`;
- run the same commit as the Vercel deployment, so Replay's code check matches (Replay compares the
  attested `code_hash` with the deployment's commit, `VERCEL_GIT_COMMIT_SHA`, since a Vercel function has
  no git checkout);
- be started with the same `API_KEY` and `ENCLAVE_PUBLISH_TOKEN` as the Vercel project, and with
  `RPC_URL`, `SAS_CREDENTIAL`, `SAS_SCHEMA`, `GATE_PROGRAM_ID` for devnet. With
  `ENCLAVE_WRITE_REQUIRES_API_KEY=1` (the Render default) uploads and runs need the API key too; the web
  sends `x-api-key` on every call, so nothing else is needed.

Packs, reports and the asset index are sealed files in `ENCLAVE_DATA_DIR`. On a free Render service that
disk is ephemeral: a restart, redeploy or spin-down forgets every pack and the "revoked" records. The
Console then shows no latest packs, and Audit and Replay ask for a new Inspect; stamps on chain are
unaffected. A persistent disk at `ENCLAVE_DATA_DIR` (a paid Render feature) keeps them.

A sleeping free Render instance takes a while to wake; the first Inspect after a pause can be slow (the
inspect route allows 60 s). See docs/render.md, "Keep it awake".

## Checking a deployment

1. Open `/console`. The status line shows the backend reachable and its `code_hash`.
2. Inspect `cindermaw-clean.zip`, then Publish. Open the marketplace listing and Buy: the purchase passes.
3. Open the Auditor for the asset: check a record, then Replay. All fields match.
4. Inspect `cindermaw-forged-slab.zip`, Publish (revokes), Buy (refused with `AttestationMissing`).
5. Reset demo republishes the clean pack.

Each step can hit a different function instance; the state lives on the backend.

## Building locally like Vercel

`pnpm --filter @inquest/web build` from the repo root runs the same build. After it, the traced files
for each function are listed in `web/.next/server/app/**/route.js.nft.json`: the sample zips are traced
into the Console, inspect, reset and samples routes, and `fixtures/trust/roots.pem` into replay.
