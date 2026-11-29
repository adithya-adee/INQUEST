# @inquest/enclave

## Enclave (Phala dstack)

Level 3 of the trust ladder. The key that signs SAS attestations is derived
inside an Intel TDX confidential VM run by dstack, and a TDX quote binds that
key and the pipeline's `code_hash` to the measured app. The gate's enclave
mode (contract `docs/contract/onchain-v1.md` §15) then accepts only
attestations signed by a key that has an admin-registered `EnclaveRecord` with
the trusted measurement.

```
dstack GetKey("inquest/publisher/v1", "signing", "ed25519") ─► 32-byte seed ─► Ed25519 signer (kit)
report_data = SHA-512("inquest:enclave:v1" || pubkey(32) || utf8(code_hash))   (64 bytes)
dstack GetQuote(report_data) ─► TDX v4 quote, signed by a Quoting Enclave
measurement = RTMR3 (48 B)      doc_hash = SHA-256(raw quote bytes)      platform = 5 (Intel TDX)
```

### Evidence pipeline inside the enclave

The enclave does not sign a report somebody else computed. It receives the
PDFs, runs the evidence pipeline itself and signs its own verdict, so the
quote's `code_hash` covers the checks, the NAV and the Merkle tree:

```
sponsor ── POST /packs (manifest + PDFs) ──► enclave ─┬─ evidence pipeline (evidence-api, unchanged):
                                                      │    ingest, extraction, checks, NAV, Merkle
                                                      ├─ sealed storage: manifest, PDFs, pack_secret, report
                                                      │    as AES-256-GCM ciphertext under a TEE-derived key
        POST /packs/{id}/run ──────────────────────►  ├─ report (deterministic, code_hash = INQUEST_CODE_HASH)
        POST /publish {pack_id} (Bearer) ──────────►  └─ reconcile from its OWN stored report, signed with the
                                                           enclave key ─► SAS attestation ─► gate (mode 1)
```

- **Pipeline:** the routes and logic are `@inquest/evidence-api`'s own:
  `buildPackApp` over a `PackBackend`, and `runStoredPack`. The enclave
  supplies the storage, so nothing is copied or forked. Same pack, same
  `pack_secret` and same `code_hash` give byte-identical reports: tests check
  `fixtures/report_pass.json` and `report_fail_c02.json` byte for byte, and the
  collectible packs (`fixtures/collectibles/cindermaw/`) uploaded over HTTP
  reproduce `report_collectible_pass.json` and `report_collectible_fail_c03.json`.
- **Publish:** `POST /publish` reads the report the enclave stored for that
  `pack_id`. There is no `EVIDENCE_API_URL` and no outbound fetch, so an
  operator cannot hand the enclave a report to sign.
- **Sealed storage** (`src/sealed-store.ts`, data dir `ENCLAVE_DATA_DIR`,
  default `/data`):
  - Root key = dstack `GetKey("inquest/storage/v1")`, 32 bytes, derived inside
    the TEE. It is never logged or written.
  - Pack key = HKDF-SHA256(root, salt = `pack_id`, info = `"inquest:pack:v1"`).
  - Each object is stored as `nonce(12) ‖ AES-256-GCM ciphertext ‖ tag(16)`,
    with AAD = `pack_id "/" object`. Moving or swapping an object fails
    authentication.
  - On-disk names are `HMAC(pack key, object)`, so document file names don't
    leak either. Writes are atomic, and reads decrypt in memory only.
  - `pack_secret` exists only inside the sealed pack. The enclave has no
    `PACK_SECRET_KEY`.
- **Simulator caveat:** with the dstack simulator, `GetKey` is HKDF-SHA256
  over the `k256_key` in the simulator's `appkeys.json`. By default that is
  upstream's public `sdk/simulator/appkeys.json`, so the storage key **and the
  signing key** are reproducible by anyone with the simulator (signer
  `3uo1GCPb…9g7B`). Fine for localnet and tests; never register that key on a
  public cluster. With private app keys (`ENCLAVE_APPKEYS`, below) the keys
  are as secret as that file, still **not hardware-protected**. Local sealed
  data is a functional demo, not confidentiality.
- **Phala Cloud:** `GetKey` is derived by the dstack KMS from the app identity.
  A new build (new compose hash) gets a different key, so it cannot read the old
  sealed packs unless the KMS policy allows key migration for that app. Plan
  data migration with that in mind.

**Verdict inputs belong in the image.** Anything that changes verdicts must be
measured, so it ships in the image and never comes from the sealed env. The C08
PDF signature trust list (`fixtures/trust/roots.pem`) is one example: it is
committed code, covered by `code_hash`, and evidence-api loads it only from that
path (there is no env override). The Dockerfile copies `fixtures/` and
`Dockerfile.dockerignore` keeps only `fixtures/trust/roots.pem` and the public
certificates in `fixtures/trust/certs/`, so the list is part of the measured
image and no test key enters the build. The compose env allow-list still
rejects any trust-list variable, so the unmeasured env cannot swap it. The in-process pipeline runs
evidence-api's own `ingest`/`runPipeline`, so new `PackFile` fields and
checks arrive with no enclave change.

The enclave reuses `@inquest/publisher` for `reconcile` (contract §10) and
the RPC chain client, with the enclave signer as payer and SAS signer.

**Typing note:** evidence-api and core are written for the base tsconfig, which
doesn't have `noUncheckedIndexedAccess`. The enclave keeps its strict config:
`tsconfig.deps.json` checks those two packages under their own config and
emits declarations into `dist/types/`, and `tsconfig.check.json` (used by
`pnpm typecheck`) maps the packages to those declarations. Runtime resolution
(tsx, vitest) uses the real sources.

### Local TEE environment

Locally the TEE is **the dstack simulator plus a local Quoting Service with a
dev root of trust**. On Phala Cloud the quote is signed by Intel's hardware
Quoting Enclave and verifies against Intel's root; the verifier code is the
same, only the configured trust root differs.

```
enclave ──GetKey/GetQuote──► dstack simulator (upstream sdk/simulator, :8090)
   │                           returns a TDX quote: header + TD body (MRTD, RTMR0-3, report_data)
   └──POST /quote──────────► local Quoting Service (enclave/src/dev-qe, :8091)
                               re-signs it: attestation key ◄ QE report ◄ PCK leaf ◄ PCK CA ◄ INQUEST local dev root
verify-enclave ── checks the chain against ENCLAVE_TRUST_ROOTS (the dev root locally, Intel's root on Phala)
```

- **dstack simulator:** upstream's guest agent with a captured TDX quote into
  which it patches the requested `report_data`. Its guest agent links a
  Linux-only crate, so on macOS the script builds and runs it in a Linux
  container and exposes the v0 API on TCP. dstack is pinned to rev `b43a8a4b`.
- **Local Quoting Service:** keeps the header and TD report body byte for byte
  and rebuilds the signature data the way a DCAP QE does (layout below). On
  first start it creates a P-256 dev PKI in `.dstack/dev-pki/` (gitignored;
  private keys mode 0600): `INQUEST local dev root` → `INQUEST local dev PCK CA`
  → `INQUEST local dev PCK`, plus the attestation key. Later starts reuse it, so
  the root fingerprint stays stable.

```bash
enclave/scripts/simulator.sh build     # clone + cargo build in rust:1.92-bookworm (~2 min)
enclave/scripts/simulator.sh start     # starts simulator + Quoting Service, prints:
export DSTACK_SIMULATOR_ENDPOINT=http://127.0.0.1:8090
export ENCLAVE_QE_URL=http://127.0.0.1:8091
export ENCLAVE_TRUST_ROOTS=$PWD/.dstack/dev-pki/root.cert.pem
enclave/scripts/simulator.sh status    # simulator version + dev root fingerprint

INQUEST_CODE_HASH=$(git rev-parse HEAD) ENCLAVE_PUBLISH_TOKEN=<random, ≥16 chars> \
API_KEY=... ENCLAVE_DATA_DIR=$PWD/.localnet/enclave-data \
RPC_URL=http://127.0.0.1:8899 SAS_CREDENTIAL=... SAS_SCHEMA=... \
  pnpm --filter @inquest/enclave start          # listens on 127.0.0.1:8787

pnpm --filter @inquest/enclave verify            # verification report; exit 1 on any failed check
ADMIN_KEYPAIR=<path> pnpm --filter @inquest/enclave verify -- --send --rpc http://127.0.0.1:8899

enclave/scripts/simulator.sh stop                # stops both
```

On Linux, `DSTACK_SIM_NATIVE=1 enclave/scripts/simulator.sh build|start` runs
the simulator natively on a unix socket (`.dstack/run/dstack.sock`).

**Private app keys and a persistent dev PKI** (required before the enclave key
signs anything on a public cluster, see [docs/devnet.md](../docs/devnet.md#enclave-on-devnet)):

```bash
pnpm enclave:appkeys --out ~/.config/inquest/enclave-appkeys.json   # once; 0600, refuses to overwrite
ENCLAVE_APPKEYS=~/.config/inquest/enclave-appkeys.json \
ENCLAVE_DEV_PKI_DIR=~/.config/inquest/dev-pki \
  enclave/scripts/simulator.sh start --devnet
```

- `pnpm enclave:appkeys` writes a fresh `appkeys.json` in dstack's `AppKeys`
  format (KeyProvider `None`): random `disk_crypt_key` / `env_crypt_key`, a
  fresh secp256k1 `k256_key` (the root every `GetKey` derives from), a fresh
  self-signed P-256 CA in `ca_cert` + `key_provider.None.key`, and a zero
  `k256_signature` (there is no KMS to sign it; dstack only echoes it in
  `GetKey`'s signature chain, which INQUEST does not use). It prints the enclave
  pubkey the file yields, never key bytes.
- `ENCLAVE_APPKEYS` makes `simulator.sh start` copy that file into `.dstack/run`
  (mode 0600) instead of upstream's. `--devnet` refuses to start without it, with
  upstream's public keys (same `k256_key`, or the known public signer), or with
  `ENCLAVE_DEV_PKI_DIR` unset or inside the repo. The checks run before the
  previous instance is stopped. Without `--devnet` (localnet, tests, CI) the
  default stays upstream's keys.
- Same file, same key: the enclave key is re-derived on every start, so it is
  stable across simulator and enclave restarts. Back the file and the dev PKI
  directory up; losing the app keys means a new enclave key, and a regenerated
  dev PKI means a new root fingerprint (`devnet:setup --rotate` re-registers).
- `DSTACK_SIM_CONTAINER` renames the Docker container, so a second simulator can
  run from another checkout beside a first one on other ports (`DSTACK_SIM_PORT`,
  `ENCLAVE_QE_PORT`; `.dstack/run` and the QE pid file are per checkout).

Before `/publish` can create attestations the enclave pubkey (`GET
/attestation` → `pubkey`) must be funded (it pays fees) and be an authorized
signer of the SAS credential, and the gate's `expected_signer` must be that
key. That is demo-stack setup, not done by this package.

Env: `INQUEST_CODE_HASH` (required, 40 lowercase hex; the `code_hash` in
every report and in the quote binding), `API_KEY` (x-api-key for
`/packs/{id}/report` and `/proof`; unset makes them always 401),
`ENCLAVE_DATA_DIR` (sealed storage, default `/data`), `ENCLAVE_PUBLISH_TOKEN`
(bearer token for `/publish`, at least 16 non-space chars; unset disables
`/publish`), `ENCLAVE_PORT` (default 8787), `ENCLAVE_HOST` (default
127.0.0.1; 0.0.0.0 in the image),
`DSTACK_SIMULATOR_ENDPOINT` (simulator only), `ENCLAVE_QE_URL` (local Quoting
Service; defaults to `http://127.0.0.1:8091` when the simulator endpoint is
set, `none` disables it, unset on Phala), and the publisher's `RPC_URL`,
`RPC_WS_URL`, `SAS_CREDENTIAL`, `SAS_SCHEMA`, `GATE_PROGRAM_ID`. Without the publisher env the service still
starts and serves `/attestation`; `/publish` returns an error line. The
Quoting Service reads `ENCLAVE_QE_HOST` / `ENCLAVE_QE_PORT` (127.0.0.1:8091)
and `ENCLAVE_DEV_PKI_DIR`. The verifier reads `ENCLAVE_TRUST_ROOTS` (PEM
paths, `:` or `,` separated) or `--trust-roots`, and `ENCLAVE_QE_IDENTITIES`
or `--qe-identity` (see Verification).

The service forces HTTP/1.1 for its outbound fetch (`forceHttp1()` from
`@inquest/publisher/http1`, first statement of `src/bin/enclave.ts`). On Node 26
the built-in fetch otherwise negotiates HTTP/2 with HTTPS RPC endpoints and
could busy-loop at 100% CPU on a closing session until `/health` stopped
answering (see `docs/devnet.md`, Troubleshooting).

### HTTP contract

Enclave:

| Route | Response |
|---|---|
| `GET /health` | `200 {"ok":true, "status":"ok", "code_hash"}` (the enclave's and the evidence API's shapes in one) |
| `POST /packs` (multipart manifest + PDFs) | `201 {pack_id, asset_id, pack_secret, files_received, note}`; `pack_secret` is returned once. Errors 413/415/422 as in [docs/evidence-api.md](../docs/evidence-api.md) |
| `POST /packs/{id}/run` | `200` report (idempotent, byte-identical); 404 unknown pack |
| `GET /packs/{id}/report` | `200` report; `x-api-key: <API_KEY>` (or `Authorization: Bearer <API_KEY>`); 401/404/409 |
| `GET /packs/{id}/proof/{record_id}` | `200` Merkle proof; API key; 401/404/409 |
| `GET /attestation` | `200 {pubkey, code_hash, report_data_hex, quote_hex, event_log, measurement_hex, doc_hash_hex, platform: 5, trust_root_fingerprint}` |
| `POST /publish` body `{"pack_id":"…"}`, header `Authorization: Bearer <ENCLAVE_PUBLISH_TOKEN>` | `200` publisher log line `{pack_id, asset_id, attestation, action, signatures}`; `502 {pack_id, action:"error", signatures:[], error}` on failure |
| `PUT /assets/{asset_id}/latest` body `{pack_id, source: {kind: "sample"\|"upload", name}}` | `200 {asset_id, latest: {pack_id, source, overall}, published?}`; API key; the pack must have been run and its report be for `asset_id` (409 `not_run` / `asset_mismatch`), 404 unknown pack, 400 bad body |
| `GET /assets/latest` | `200 {assets: [{asset_id, latest?, published?: {pack_id, action}}]}` sorted by `asset_id`; API key |
| `GET /assets/{asset_id}/latest` | `200` that entry, or 404; API key |
| `GET /packs/{id}/bundle` | `200 {pack_id, pack_secret, files: {name: base64}}` (`manifest.json` and the stored documents, for the web's Replay); API key; 404 unknown pack |

- `pubkey` is base58; hex fields are lowercase; `event_log` is dstack's event
  log string, verbatim (replay it to check RTMR3).
- `trust_root_fingerprint` is `sha256:<hex>` of the last certificate in the
  quote's PCK chain (or `null` if it has none). It is a claim for display;
  the verifier trusts only its own configured roots.
- `POST /packs` and `POST /packs/{id}/run` are open by default (as in the
  evidence API). With `ENCLAVE_WRITE_REQUIRES_API_KEY=1` (the default on
  Render) they need the same API key as `/report`; otherwise `401`.
- `/health` and `/attestation` are public. `/publish` requires
  `Authorization: Bearer <ENCLAVE_PUBLISH_TOKEN>` (compared in constant time):
  missing or wrong token `401`; no token configured `503` (publish disabled);
  more than 8 publishes running or queued `429` with `Retry-After: 5`. Auth is
  checked before the body is read. **Local stack:** send the token from your
  local env as that header; the enclave must be started with the same
  `ENCLAVE_PUBLISH_TOKEN`. On Phala it comes from the sealed env.
- The `/assets` routes keep the latest pack and the last publish per asset
  for a stateless web tier (several web instances, e.g. on Vercel; see
  [docs/vercel.md](../docs/vercel.md)). The web records a pack after running
  it; every publish the enclave makes is recorded by the enclave itself. The
  index is sealed like the packs (`<ENCLAVE_DATA_DIR>/index/assets.v1`, key
  HKDF(storage root, "inquest:index", "inquest:index:v1")). `/bundle` hands
  `pack_secret` to the API-key holder (the web server), as `POST /packs` does
  once; the web never sends it to a browser.
- `/publish` accepts exactly `{pack_id}`. A body carrying a report or any other
  field is `400`; the report is always the one the enclave computed and
  sealed for that pack (`POST /packs/{id}/run` first, otherwise `502` "has
  not been run"). Bodies over 4 KiB are `413`.
- Publishes are serialized per asset (two publishes for the same asset would
  race on its attestation PDA); different assets run concurrently. Reading
  the stored report is bounded at 15 s and each RPC call
  (account read, send + confirm) at 60 s, so a stuck publish returns a `502`
  error line promptly. A timed-out **send** may still land, so its asset stays
  locked until the raw send settles, capped at 180 s (a transaction cannot
  land after its blockhash expires, about 60–90 s). The next publish for that
  asset then sees the result. Other assets are never blocked.
- The evidence routes are evidence-api's, so their status codes and error
  shape (`{error, message}`) are the same as in docs/evidence-api.md. On the
  enclave paths, a wrong method is `405`.

Local Quoting Service: `GET /health`; `GET /root` → `{name, pem, fingerprint}`;
`POST /quote {quote_hex}` → `{quote_hex}` (input: a TDX v4 quote or its
632-byte header‖body).

### Quote and certification data layout

`src/quote.ts` parses the TDX ECDSA quote v4 (offsets from Intel's TDX DCAP
quote format, as in `dcap-qvl` and dstack's `TDX_QUOTE_REPORT_DATA_RANGE =
568..632`):

| Field | Offset | Size |
|---|---|---|
| version (=4) / att. key type (=2) / tee_type (=0x81) | 0 / 2 / 4 | 2 / 2 / 4 |
| TDATTRIBUTES (bit 0 = DEBUG) | 168 | 8 |
| MRTD | 184 | 48 |
| RTMR0 / 1 / 2 / 3 | 376 / 424 / 472 / 520 | 48 each |
| report_data | 568 | 64 |
| signature_data_len | 632 | 4 |
| signature data | 636 | len |

Signature data (DCAP v4):

| Field | Size |
|---|---|
| quote signature: ECDSA P-256 `r‖s` over header‖body (bytes 0..632) | 64 |
| attestation public key (P-256 `x‖y`) | 64 |
| certification data type = 6 (QE report certification data), size | 2 + 4 |
| ↳ QE report (SGX report body: ATTRIBUTES at 48, MRSIGNER at 128, ISVPRODID at 256, `report_data` at 320) | 384 |
| ↳ QE report signature: ECDSA P-256 `r‖s` by the PCK leaf key | 64 |
| ↳ QE auth data length + data | 2 + n |
| ↳ certification data type = 5 (PCK chain), size, PEM chain leaf → CA → root | 2 + 4 + n |

The attestation key is certified by the QE report:
`QE report.report_data = SHA-256(attestation key ‖ QE auth data) ‖ 0³²`.
Lengths are checked strictly. dstack returns the configfs-tsm buffer, which
can carry zero padding after the signature data; zero padding is tolerated,
any non-zero trailing byte is rejected.

The simulator's captured quote is a genuine Intel quote: with Intel's SGX Root
CA as trust root, its chain, QE report signature and attestation-key binding
all verify under this code, and only the quote signature fails (the simulator
patched `report_data`). A test pins this as a conformance check.

The local Quoting Service follows the same layout. Its QE report is minimal:
`MRENCLAVE = SHA-256("inquest:dev-qe:v1")`, `MRSIGNER =
SHA-256("inquest:dev-qe:signer:v1")`, `ISVPRODID = 2`, the key binding in
`report_data`, everything else zero, and 32 bytes of fixed QE auth data. Its
PCK CA has `pathLen 0` and the root `pathLen 1`, like Intel's chain.

**Measurement = RTMR3.** MRTD and RTMR0–2 measure the firmware, kernel and
rootfs of the dstack OS image, which are identical for every app on that
image. RTMR3 is where dstack extends the app's identity: `app-id`,
`compose-hash` (SHA-256 of the app-compose, which pins this image by digest),
`instance-id` and `key-provider`. It is the only 48-byte register that changes
when our code changes, and dstack 0.6 makes it system-owned (apps can no
longer extend it). dstack's verification guide (`docs/verification.md`) names
RTMR3 event-log replay as the TDX app-identity check. `mr_config_id` is set by
the host VMM at launch and is not what dstack's verifier uses for app identity
on TDX, and `mr_aggregated`/`compose_hash` are 32-byte values reported by
`Info`, not quote registers. Caveat: RTMR3 includes `instance-id`, so a
redeploy to a new instance gives a new measurement and the admin must
re-register and update the policy. The auditor should also replay `event_log`
to RTMR3 and check `compose-hash` against the published compose.

### Verification

`verify-enclave` fetches `/attestation` and checks, from the quote bytes alone
(sample from the live local environment, with `--expect-mrtd` given):

```
  ✓ platform is Intel TDX (5)
  ✓ code_hash is a 40-hex commit
  ✓ pubkey is a base58 Ed25519 key
  ✓ quote parses as TDX v4 (ECDSA P-256)
  ✓ certification data: QE report + PCK chain (DCAP v4 types 6/5)
  ✓ PCK chain parses (3 certificates)
  ✓ chain ends at a trusted root (INQUEST local dev root)
  ✓ chain signatures, issuers and validity
  ✓ certificate roles (leaf non-CA + digitalSignature; CA + pathLen)
  ✓ QE report signed by the PCK leaf key
  ✓ QE report binds the attestation key
  ✓ QE identity (MRSIGNER, ISVPRODID) is expected (INQUEST local dev QE)
  ✓ QE is not a debug enclave
  ✓ quote signed by the attestation key
  ✓ TD is not in DEBUG mode (TDATTRIBUTES bit 0)
  ✓ MRTD = expected value
  ✓ report_data = SHA-512(domain || pubkey || code_hash)
  ✓ report_data_hex matches the quote
  ✓ measurement_hex = RTMR3
  ✓ doc_hash_hex = SHA-256(quote)
  ✓ trust_root_fingerprint matches the chain root
  trust root: INQUEST local dev root (sha256:14e08a89…dcdc5376)
  MRTD   e53236d4…1e115822  (pinned ✓)
  RTMR0  6203948b…c0d7fa94  (not pinned)
  RTMR1  0ea1ad39…4670a2c306  (not pinned)
  RTMR2  1c985408…fb6fd306f1  (not pinned)
  RTMR3  f28a1490…0226affadf  (gate measurement)
  scope: chain, QE identity, signatures and binding; TCB status and CRLs are not checked here
RESULT: PASS
```

- **Certificate roles:** the PCK leaf must not be a CA and must carry
  `digitalSignature`; every issuer must have `basicConstraints CA:TRUE`,
  `keyCertSign` when keyUsage is present, and a `pathLen` that covers the
  intermediates below it.
- **QE identity:** the QE report's MRSIGNER and ISVPRODID must match an
  allowed identity, and the QE must not be a debug enclave. The default list
  is the INQUEST dev QE and Intel's TDX QE (`MRSIGNER
  dc9e2a7c6f948f17474e34a7fc43ed030f7c1563f1babddf6340c82e0e54a8c5`,
  `ISVPRODID 2`, from Intel's TD_QE identity; the Intel quote the simulator
  replays carries exactly these). Restrict it with `--qe-identity dev`,
  `intel` or `<mrsigner hex>:<isvprodid>` (comma separated). For
  production pass `--qe-identity intel`.
- **TD DEBUG:** a TD with `TDATTRIBUTES.DEBUG` set (the host can read and
  write its memory) fails, however well it is signed.
- **Image registers:** MRTD and RTMR0–2 are always printed. Pass
  `--expect-mrtd`, `--expect-rtmr0`, `--expect-rtmr1`, `--expect-rtmr2`
  (48-byte hex, for example from a reproducible dstack OS build) to check them;
  otherwise they print as `not pinned`.
- **Event log:** every RTMR3 event's digest is recomputed from its contents
  (`SHA-384(u32le(event_type) ‖ ":" ‖ event ‖ ":" ‖ payload)`, or
  `SHA-384(preimage)` for v2 events) and the log must replay to the quote's
  RTMR3. The `compose-hash` event is then printed.
- **Code pin (required for `--send`):** `--expect-rtmr3 <48-byte hex>` and/or
  `--expect-compose-hash <sha256 of the deployed compose>` (the value
  `render-compose` prints) tie the key to the code you reviewed. Without
  either, RTMR3 prints as `not pinned`, the result is
  `RESULT: PASS (cryptographic checks only; code measurement NOT pinned)`,
  and `--send` is refused with exit 3. A valid quote from *any* app on a
  trusted platform would otherwise pass.

An untrusted root, a broken chain, a wrong certificate role, an unknown or
debug QE, a debug TD, a replay or pin mismatch, a bad signature or a binding
mismatch is `✗` and exits 1; no configured roots exits 2; `--send` without a
code pin exits 3. `--send` only runs after a code-pinned PASS.

**Local stack:** `scripts/local-up.ts` registers the enclave from
`/attestation` directly rather than through `verify-enclave --send`. That path
trusts the local operator (who runs the simulator, the dev QE and the enclave
on the same machine); it is a demo convenience, not a verification.

### Trust statement

- **On-chain (gate, mode 1):** the attestation signer has an admin-registered
  `EnclaveRecord` whose measurement equals the policy's and which has not
  expired. The gate does not verify the TDX quote.
- **Off-chain (anyone):** `verify-enclave` proves the quote was signed by an
  attestation key that a QE report certifies, that the QE report was signed by
  a PCK certificate chaining to a root *the verifier configured*, and that the
  quote binds the enclave's pubkey and `code_hash` with the reported RTMR3 and
  `doc_hash`. It always names that root, and it checks certificate roles, the
  QE identity, and that neither the TD nor the QE is in debug mode. It does
  not check TCB status, CRLs or QE ISVSVN levels; for production quotes the
  admin also runs full DCAP
  verification (Phala trust center or https://proof.t16z.com) before
  registering, and `doc_hash` lets anyone re-check the same document.
- **Local environment:** a PASS means "verified against the INQUEST local dev
  root", nothing more. The dev root is a key on this machine: the Quoting
  Service signs whatever header and body it is sent, with no hardware
  isolation, and anyone who can reach 127.0.0.1:8091 can mint quotes. It
  exists so the full flow (signed quote → chain → registration → gate) runs
  locally. Never put the dev root in a production trust store.
- **Phala Cloud:** no local Quoting Service (`ENCLAVE_QE_URL` unset); dstack
  returns the hardware QE's quote and the verifier is pointed at Intel's SGX
  Root CA.
- `verify-enclave --send` refuses mainnet (hostname and genesis hash) and
  checks the instruction discriminators against `idl/inquest_gate.json` before
  sending `register_enclave` + `set_enclave_policy(1, measurement)` in one
  transaction. `ADMIN_KEYPAIR` is read only at runtime, never in tests.

### Deploy to Render (simulated TEE)

`enclave/Dockerfile.render` runs the dstack simulator, the local Quoting
Service and the enclave in one container on a Render Free web service,
supervised by `src/bin/render.ts`. App keys and the dev PKI come from Render
Secret Files; the supervisor refuses the public upstream keys and never
generates a PKI. Still the dev root, not Intel. Settings and the devnet
re-registration: [docs/render.md](../docs/render.md).

### Deploy to Phala Cloud (later)

`enclave/docker-compose.yml` is a **template**. The compose file is measured
into RTMR3 (compose-hash), but the env file is sealed, not measured, so the
image must be a literal `name@sha256:<digest>` in the compose and is never
taken from env. The template's placeholder digest is refused, so it cannot be
deployed as-is.

1. Build and push the image from the repo root, with the commit as code hash:
   `docker build -f enclave/Dockerfile --build-arg INQUEST_CODE_HASH=$(git rev-parse HEAD) -t <registry>/inquest-enclave .`
   and note the pushed digest.
2. Render the measured compose (refuses tags, placeholders, `${…}`
   interpolation, `build:`, `env_file:`, and any environment name outside
   the allow-list `API_KEY RPC_URL RPC_WS_URL SAS_CREDENTIAL
   SAS_SCHEMA GATE_PROGRAM_ID ENCLAVE_PUBLISH_TOKEN`, so for example
   `NODE_OPTIONS` cannot be injected from the unmeasured env; prints the
   compose SHA-256):
   `pnpm --filter @inquest/enclave render-compose -- --image <registry>/inquest-enclave@sha256:<digest> --out .dstack/deploy/docker-compose.yml`
3. Put the publisher env and `ENCLAVE_PUBLISH_TOKEN` in a local env file that
   Phala encrypts client-side, then
   `phala deploy -n inquest-enclave -c .dstack/deploy/docker-compose.yml -e .env --wait`
4. Verify the quote on the trust center, then run
   `verify-enclave --url https://<app>/ --trust-roots <Intel SGX Root CA PEM> --qe-identity intel --expect-compose-hash <compose_sha256 from step 2> --send --rpc <devnet rpc>`
   with the admin key. The compose-hash pin is checked by replaying the event
   log to RTMR3; `--send` is refused without it (or `--expect-rtmr3`).

The compose mounts `/var/run/dstack.sock`; on Phala `GetKey` is derived by the
dstack KMS from the app identity, so the same app keeps the same key across
restarts. No secrets are baked into the image.

**dstack socket permissions.** The image runs as the non-root `node` user
(uid 1000), which needs read+write on the socket. At startup the enclave
checks this and exits 78 with a clear message if the socket is missing or
not usable (for example `dstack socket /var/run/dstack.sock is not
readable/writable by uid 1000 gid 1000 (socket owner 0:0, mode 600): EACCES`)
instead of failing later with a bare EACCES. I could not test this on Phala.
If the platform socket is root-only, uncomment one override in the compose
template and re-render: `group_add: ["<socket gid>"]` (preferred) or
`user: "0:0"`. Both change the measured compose hash, so pin the new one.

### Tests

`pnpm --filter @inquest/enclave test`:

- **Quote parser:** reads the raw simulator quote (`test/fixtures/sim-quote.json`, public data) and rejects malformed inputs.
- **Dev PKI and signing:** issues the dev PKI, and QE-signed quotes verify against the dev root.
- **Fail-closed cases:** another root, a tampered body byte, tampered report_data, a tampered signature, a swapped attestation key, a tampered QE report, a broken chain, and expired certificates all fail.
- **Review fixes:** certificate roles and pathLen, QE identity and QE debug, TD DEBUG, MRTD/RTMR pins, the measured-compose renderer, URL joining, `/publish` auth (401/503/429), and publisher timeouts with per-asset serialization.
- **Intel conformance:** checks against the captured Intel quote.
- **Identity and auditor:** report_data binding, signer derivation, and the auditor checks.
- **Gate:** instruction encoding against the IDL.
- **HTTP:** enclave and Quoting Service routes, with mocked dstack and chain.
- **Sealed storage and pipeline:**
  - The store round-trips every object.
  - No plaintext on disk: no `%PDF`, owner name, asset id, file names or `pack_secret` bytes.
  - Tampered ciphertext, a swapped object or pack (AAD) and a different root key all fail.
  - The fixture reports come out byte-identical.
- **Service (`service.test.ts`):**
  - Mirrors evidence-api's route tests: 422/413/415/404/409/401, idempotent `/run`, proofs, offline replay.
  - `/publish` from the stored report makes no outbound fetch.

`test/simulator.integration.test.ts` runs against the live simulator and
Quoting Service when `DSTACK_SIMULATOR_ENDPOINT` is set. Refresh the raw
fixture with `pnpm --filter @inquest/enclave capture-fixture` (with
`ENCLAVE_QE_URL=none` semantics: it records the simulator's own quote).
