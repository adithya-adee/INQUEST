# Setup and running

Everything needed to run INQUEST beyond the README's [simulated quickstart](../README.md#try-it-yourself).

## Requirements

- **Node 22 or later** and **pnpm 9** (pinned in `package.json`). Node 26 is the tested version; CI runs on
  Node 26 and Node 22.
- If `pnpm` isn't installed: on Node 22–24 run `corepack enable`; Node 25 and later no longer ship corepack,
  so run `npm install -g pnpm@9`.
- Solana layer only: Rust 1.89.0 (pinned in `rust-toolchain.toml`), Solana CLI 4.1.2, Anchor 1.2.2 via `avm`.

```sh
pnpm install
pnpm hooks                 # git hooks: gitleaks + fmt/lint pre-commit, strips AI trailers
cp .env.example .env       # evidence API; set API_KEY and PACK_SECRET_KEY outside local dev
```

## Evidence API

```sh
export INQUEST_CODE_HASH=$(git rev-parse HEAD)   # PowerShell: $env:INQUEST_CODE_HASH = git rev-parse HEAD
pnpm --filter @inquest/evidence-api start        # http://localhost:8000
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

Full reference with examples, status codes, the check table and asset types:
**[evidence-api.md](evidence-api.md)**.

## Web demo

```sh
cp web/.env.example web/.env.local    # same API_KEY as .env
pnpm --filter @inquest/web dev        # http://localhost:3100
```

`CHAIN_MODE` in `web/.env.local` picks where stamps go. Restart the web server after changing it.

| Mode | `CHAIN_MODE` | What happens |
|---|---|---|
| Simulated (default) | `simulated` | The real publisher logic against an in-memory SAS; the gate's checks run in contract order over the same account bytes. No keys, no transactions; every on-chain step is labelled **Simulated**. |
| Local stack | `chain`, localhost `RPC_URL` | Real transactions on a local validator. `pnpm local:up`, then `INQUEST_ENV_FILE=../.localnet/env`. |
| Devnet | `chain`, devnet `RPC_URL` | Real transactions on devnet. After `pnpm devnet:setup`, `INQUEST_ENV_FILE=../.devnet/env` ([devnet.md](devnet.md#point-the-web-ui-at-devnet)). |

Publishing in chain mode: `PUBLISH_MODE=direct` (default) signs on the web server with `PUBLISHER_KEYPAIR`;
`PUBLISH_MODE=enclave` sends `POST {ENCLAVE_URL}/publish` with a bearer token and the enclave signs. The
devnet gate runs enclave mode 1, so on devnet use `PUBLISH_MODE=enclave` with `EVIDENCE_API_URL=<ENCLAVE_URL>`
([devnet.md](devnet.md#enclave-on-devnet)).

Recording the video, click path and gotchas: **[web-demo.md](web-demo.md)**.

## Local stack (everything on this machine)

```sh
pnpm local:up && pnpm local:demo all && pnpm local:down
```

A Solana test validator with SAS and the gate, the evidence API, the publisher and the gate CLI on
`127.0.0.1`: no faucet or cloud account. Prerequisites, expected output and the enclave path:
**[demo.md](demo.md)**.

## Devnet (your own keys)

```sh
ADMIN_KEYPAIR=… PUBLISHER_KEYPAIR=… CALLER_KEYPAIR=… pnpm devnet:setup && pnpm devnet:demo
```

After you deploy the gate to devnet, `devnet:setup` creates the SAS credential and schema and the gate
Config (idempotent), and `devnet:demo` runs pass / tamper / proof with an Explorer link per transaction.
With the enclave: `pnpm devnet:enclave`, then `pnpm devnet:setup --enclave-url http://127.0.0.1:8787`.
Keys, funding, deploy and the web UI: **[devnet.md](devnet.md)**.

## Hosting

The web app deploys to Vercel ([vercel.md](vercel.md)) and the simulated-TEE backend (dstack simulator, local
Quoting Service and enclave) to Render ([render.md](render.md)). The Vercel functions talk to the Render
enclave server to server; the browser never sees its keys.

## Tests

```sh
pnpm typecheck
pnpm test              # every package: unit, property, API, determinism, code_hash guard, replay, web
pnpm fixtures:check    # report fixtures still match the pipeline; schema, vectors and sample zips current
pnpm lint && pnpm -r --if-present run lint
pnpm fixtures          # regenerate fixtures; rewrites only stale report fixtures

anchor build && cargo test    # gate program in LiteSVM against the real devnet SAS binary
```

On Windows, the LiteSVM-based TypeScript tests (`publisher/test/litesvm.test.ts`,
`scripts/test/devnet*.test.ts`) can't load LiteSVM's native binding, and a few enclave tests assume POSIX
file modes and bash; run those on Linux or macOS (CI does).

`pnpm --filter @inquest/web shoot <outDir>` drives the main flow headless through the real UI (upload the
clean and forged Cindermaw packs, publish, buy, audit) against a running quickstart, asserts each step and
saves the screenshots used in [images/](images/).
