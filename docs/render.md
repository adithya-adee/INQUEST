# The simulated-TEE backend on Render

One Render **Free** web service runs the INQUEST "TEE server" in a single Docker container
(`enclave/Dockerfile.render`):

| Part | Where | What |
|---|---|---|
| dstack guest-agent **simulator** | unix socket in a private tmp dir | upstream `dstack-simulator` at the rev `enclave/scripts/simulator.sh` pins, built natively in the image; derives the enclave keys from **your** `appkeys.json` |
| local **Quoting Service** (dev QE) | `127.0.0.1:8091`, inside the container only | re-signs quotes under **your** dev PKI |
| **enclave** service | `0.0.0.0:$PORT` (Render's `PORT`, 10000) | evidence pipeline over sealed storage, `/attestation`, `/publish` |

A TypeScript supervisor (`enclave/src/bin/render.ts`) checks everything before it starts anything, then starts
the three in order, forwards `SIGTERM`, and exits non-zero if any part dies, so Render restarts the container.

> **Honest scope.** This is a **simulated TEE on an ordinary Render server**. The quote chains to the INQUEST
> **local dev root, not Intel**, and the "enclave" key lives in a normal process whose memory Render (and
> anyone with access to the service) could read. It proves the flow (key, `code_hash` and measurement bound in a
> quote; the devnet gate enforcing the registered enclave key), not hardware protection. Devnet only.

## Before you start

You need the two files from [Enclave on devnet](devnet.md#keys-that-must-survive-app-keys-and-dev-pki):

- `~/.config/inquest/enclave-appkeys.json`: private app keys (`pnpm enclave:appkeys --out …`). They decide the
  enclave's Solana key. The container **refuses** the public upstream simulator keys.
- `~/.config/inquest/dev-pki/`: the dev PKI (7 files). Its root fingerprint is what `devnet:setup` verifies the
  quote against. The container **never generates** a PKI: if a file is missing it stops.

Use the same two files you use locally: the Render enclave then has the same pubkey and dev root as your
local one, so only `code_hash` (and `doc_hash`) change when you move the registration to Render.

## 1. Create the service (dashboard)

New, then **Web Service**, then **Public Git Repository**:

| Setting | Value |
|---|---|
| Repository | `https://github.com/adithya-adee/INQUEST` |
| Branch | `main` |
| Language / Runtime | **Docker** |
| Root Directory | *(empty)* |
| Dockerfile Path | `./enclave/Dockerfile.render` |
| Docker Build Context Directory | `.` |
| Docker Command | *(empty: the image's `CMD` runs the supervisor)* |
| Pre-Deploy Command | *(empty)* |
| Instance Type | **Free** |
| Health Check Path | `/health` (under Advanced) |
| Auto-Deploy | your choice. Every deploy changes `code_hash`, so the devnet registration has to be redone (step 5). Off keeps it stable for a demo. |

## 2. Environment variables

| Key | Value | Secret? |
|---|---|---|
| `RPC_URL` | your devnet RPC with its provider key, e.g. `https://devnet.helius-rpc.com/?api-key=…` (`https://api.devnet.solana.com` works but is rate limited). Logs show only its host. | **yes** |
| `API_KEY` | 64 hex chars (see below). Needed for `POST /packs`, `POST /packs/{id}/run`, `GET /report`, `GET /proof` | **yes** |
| `ENCLAVE_PUBLISH_TOKEN` | 64 hex chars, different from `API_KEY`. Bearer for `POST /publish` | **yes** |
| `GATE_PROGRAM_ID` | `J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG` | no |
| `SAS_CREDENTIAL` | `5oBfn6ubLZAkU4ZaVjqBAfAD5i2nAYkryCeKC29N9SBE` | no |
| `SAS_SCHEMA` | `8aMftTjfMiScM74FkcNBgG1CzPoUe1siCrH3wfk4SYVj` | no |
| `RPC_WS_URL` | optional, only if your provider's websocket URL is not derived from `RPC_URL` | yes, if set |
| `ENCLAVE_WRITE_REQUIRES_API_KEY` | optional, default `1`. Leave it: without it anyone could upload packs and use your CPU | no |

Do **not** set `PORT` (Render sets it), `INQUEST_CODE_HASH` (the image takes Render's `RENDER_GIT_COMMIT`, the
commit it was built from, and refuses to start if a second source disagrees), `DSTACK_SIMULATOR_ENDPOINT` or
`ENCLAVE_QE_URL` (the supervisor wires them).

`API_KEY` and `ENCLAVE_PUBLISH_TOKEN` must be the values in your local `.devnet/enclave-secrets`, because
`devnet:setup` and `devnet:demo` read them from there. If that file exists, copy its two values into Render. If
not, create it and paste the same values into Render:

```sh
umask 077
printf 'ENCLAVE_PUBLISH_TOKEN=%s\nAPI_KEY=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .devnet/enclave-secrets
cat .devnet/enclave-secrets   # copy the two values into the Render dashboard
```

## 3. Secret files

Environment, then **Secret Files**, one file per row. Render mounts them read-only at `/etc/secrets/<name>`. The
names are flat (no directories); paste each file's full contents.

| Secret file name | Contents of |
|---|---|
| `enclave-appkeys.json` | `~/.config/inquest/enclave-appkeys.json` |
| `dev-pki-root.cert.pem` | `~/.config/inquest/dev-pki/root.cert.pem` |
| `dev-pki-root.priv.pem` | `~/.config/inquest/dev-pki/root.priv.pem` |
| `dev-pki-pck-ca.cert.pem` | `~/.config/inquest/dev-pki/pck-ca.cert.pem` |
| `dev-pki-pck-ca.priv.pem` | `~/.config/inquest/dev-pki/pck-ca.priv.pem` |
| `dev-pki-pck.cert.pem` | `~/.config/inquest/dev-pki/pck.cert.pem` |
| `dev-pki-pck.priv.pem` | `~/.config/inquest/dev-pki/pck.priv.pem` |
| `dev-pki-attestation.priv.pem` | `~/.config/inquest/dev-pki/attestation.priv.pem` |

All eight are about 4 KB together (Render's limit is 1 MB). The supervisor checks that the PKI files belong
together (each key matches its certificate; root, then PCK CA, then PCK) and names the file that is wrong. It
copies the app keys into a 0600 file in a private tmp dir for the simulator and deletes it on exit.

## 4. Deploy and check

The first build compiles the simulator (Rust). Locally on a 15-CPU machine that stage takes about 4 minutes
(`cargo build` 163 s); on Render's 2-CPU builder expect roughly 15 to 25 minutes. That is well under the
120-minute build limit, but it uses build pipeline minutes. Later deploys reuse the cached stage as long as
Render's layer cache holds; only the Node stage (about 20 s) is rebuilt.

When the container starts, the log shows (no secret values):

```
{"msg":"inquest-render: checks passed","port":10000,"code_hash":"<commit>","rpc_host":"devnet.helius-rpc.com","enclave_pubkey":"<pubkey>","dev_root_fingerprint":"sha256:…",…}
{"msg":"inquest-render: dstack simulator ready",…}
{"msg":"inquest-render: quoting service ready",…}
[enclave] {"msg":"inquest-enclave ready","host":"0.0.0.0","port":10000,…}
{"msg":"inquest-render: ready",…}
```

A start-up check that fails exits with code 78 and one line saying what to fix (a missing secret file, the
public app keys, a missing variable, a `code_hash` mismatch). Startup takes about 10 s on 0.5 CPU and about 60 s
on 0.1 CPU (measured locally with `docker run --cpus`).

From your machine:

```sh
SVC=https://<service>.onrender.com
curl -fsS $SVC/health                      # {"ok":true,"status":"ok","code_hash":"<commit>"}
ENCLAVE_TRUST_ROOTS=~/.config/inquest/dev-pki/root.cert.pem \
  pnpm --filter @inquest/enclave verify --url $SVC   # RESULT: PASS, trust root "INQUEST local dev root"
```

`verify` checks the quote against your local copy of the dev root: the same PKI you uploaded, so the
fingerprint matches.

### What is exposed

| Route | Auth |
|---|---|
| `GET /health`, `GET /attestation` | public (no secrets; the attestation is meant to be checked by anyone) |
| `POST /packs`, `POST /packs/{id}/run` | `x-api-key: $API_KEY` (or `Authorization: Bearer $API_KEY`) while `ENCLAVE_WRITE_REQUIRES_API_KEY=1` |
| `GET /packs/{id}/report`, `GET /packs/{id}/proof/{record}` | `x-api-key: $API_KEY` |
| `POST /publish` | `Authorization: Bearer $ENCLAVE_PUBLISH_TOKEN`; body `{pack_id}` only |

There is no CORS: only servers (the web server, the scripts) call it, never a browser.

## 5. Register the Render enclave on devnet (once per deploy)

`devnet:setup` runs on **your** machine. It verifies the remote quote against your local dev root and
registers the enclave key on devnet. It needs no access to the server beyond its public `/health` and
`/attestation`.

1. Wake the service (a free service sleeps after 15 minutes idle; the setup checks time out after a few seconds):
   `until curl -fsS $SVC/health; do sleep 5; done`
2. Check out the commit Render built: the `code_hash` in `/health`. Setup refuses a different `HEAD` or uncommitted
   report or enclave code: `git checkout <code_hash>` (in a clean worktree).
3. Register (the admin key signs; the enclave key must hold about 0.02 SOL, and setup prints the `solana transfer`
   if it does not):

   ```sh
   ADMIN_KEYPAIR=~/.config/inquest/admin.json PUBLISHER_KEYPAIR=~/.config/inquest/publisher.json \
   CALLER_KEYPAIR=~/.config/inquest/caller.json ENCLAVE_DEV_PKI_DIR=~/.config/inquest/dev-pki \
     pnpm devnet:setup --enclave-url $SVC --rotate
   ```

   `ENCLAVE_DEV_PKI_DIR` points at your local copy of the PKI you uploaded: setup reads only its `root.cert.pem`.
   `--rotate` accepts the new `code_hash` and re-registers the quote. With the same app keys and PKI as before the
   enclave pubkey and dev root are unchanged, so the SAS signers stay as they are. Setup writes
   `ENCLAVE_URL=$SVC` to `.devnet/env`.
4. `pnpm devnet:demo` now uploads, runs and publishes through the Render enclave (it sends `API_KEY` on uploads
   and runs).

Every redeploy (a new commit) changes `code_hash`: repeat steps 1 to 3. A restart of the same commit changes only
`doc_hash` (the Quoting Service re-signs on each start), which setup notes and does not re-register for.

### Web server

Point it at the Render enclave: `EVIDENCE_API_URL=$SVC` and the same `API_KEY` in `web/.env.local`. The web server
sends `x-api-key` on every call when `API_KEY` is set, `POST /packs` and `POST /packs/{id}/run` included, so
`ENCLAVE_WRITE_REQUIRES_API_KEY=1` works with it. Hosting the web on Vercel: [docs/vercel.md](vercel.md).

## Keep it awake (optional)

Point an uptime monitor (UptimeRobot, cron-job.org) at `https://<service>.onrender.com/health` every 5 minutes.
Caveats:

- One always-on free service uses about 720 of the workspace's 750 free instance hours a month. A second free
  service kept awake would run out before the month ends, and Render then suspends free services until the next
  month.
- Render may still restart a free service at any time. The disk is ephemeral: **sealed packs are lost on every
  restart, redeploy or spin-down**. The enclave key is not (it is derived from the app keys), and attestations
  already on devnet stay valid. After a restart, upload and run a pack again before you publish or fetch a proof.
