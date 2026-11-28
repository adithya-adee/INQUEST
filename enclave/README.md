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
dstack GetQuote(report_data) ─► TDX v4 quote
measurement = RTMR3 (48 B)      doc_hash = SHA-256(raw quote bytes)      platform = 5 (Intel TDX)
```

The enclave reuses `@inquest/publisher` unchanged: `fetchReport` (pull by
`pack_id` with the API key), `reconcile` (contract §10) and the RPC chain
client, with the enclave signer as payer and SAS signer.

### Run locally with the dstack simulator

The simulator is upstream's `sdk/simulator` (dstack guest agent with a captured
TDX quote; it patches `report_data` into it). Its guest agent links a
Linux-only crate, so on macOS the script builds and runs it in a Linux
container and exposes the v0 API on TCP. Everything goes into `.dstack/`
(gitignored); dstack is pinned to rev `b43a8a4b`.

```bash
enclave/scripts/simulator.sh build     # clone + cargo build in rust:1.92-bookworm (~2 min)
enclave/scripts/simulator.sh start     # prints: export DSTACK_SIMULATOR_ENDPOINT=http://127.0.0.1:8090
export DSTACK_SIMULATOR_ENDPOINT=http://127.0.0.1:8090

INQUEST_CODE_HASH=$(git rev-parse HEAD) \
EVIDENCE_API_URL=http://127.0.0.1:8000 API_KEY=... \
RPC_URL=http://127.0.0.1:8899 SAS_CREDENTIAL=... SAS_SCHEMA=... \
  pnpm --filter @inquest/enclave start          # listens on 127.0.0.1:8787

pnpm --filter @inquest/enclave verify            # auditor check, prints register_enclave args
ADMIN_KEYPAIR=<path> pnpm --filter @inquest/enclave verify -- --send --rpc http://127.0.0.1:8899

enclave/scripts/simulator.sh stop
```

On Linux, `DSTACK_SIM_NATIVE=1 enclave/scripts/simulator.sh build|start` runs
it natively on a unix socket (`.dstack/run/dstack.sock`).

Before `/publish` can create attestations the enclave pubkey (`GET
/attestation` → `pubkey`) must be funded (it pays fees) and be an authorized
signer of the SAS credential, and the gate's `expected_signer` must be that
key. That is demo-stack setup, not done by this package.

Env: `INQUEST_CODE_HASH` (required, 40 lowercase hex), `ENCLAVE_PORT` (default
8787), `ENCLAVE_HOST` (default 127.0.0.1; 0.0.0.0 in the image),
`DSTACK_SIMULATOR_ENDPOINT` (simulator only), and the publisher's
`EVIDENCE_API_URL`, `API_KEY`, `RPC_URL`, `RPC_WS_URL`, `SAS_CREDENTIAL`,
`SAS_SCHEMA`, `GATE_PROGRAM_ID`. Without the publisher env the service still
starts and serves `/attestation`; `/publish` returns an error line.

### HTTP contract

| Route | Response |
|---|---|
| `GET /health` | `200 {"ok":true}` |
| `GET /attestation` | `200 {pubkey, code_hash, report_data_hex, quote_hex, event_log, measurement_hex, doc_hash_hex, platform: 5}` |
| `POST /publish` body `{"pack_id":"…"}` | `200` publisher log line `{pack_id, asset_id, attestation, action, signatures}`; `502 {pack_id, action:"error", signatures:[], error}` on failure |

- `pubkey` is base58; hex fields are lowercase; `event_log` is dstack's event
  log string, verbatim (replay it to check RTMR3).
- `/publish` accepts exactly `{pack_id}`. A body carrying a report or any other
  field is `400`; the report is always pulled from `EVIDENCE_API_URL`. Bodies
  over 4 KiB are `413`. Publishes run one at a time.
- Wrong method `405`, unknown path `404`.

### Quote parsing and the measurement

`src/quote.ts` parses the TDX ECDSA quote v4 (header 48 B + TD 1.0 report body
584 B, then `u32` signature data length and signature data; offsets from
Intel's TDX DCAP quote format, as in `dcap-qvl` and dstack's
`TDX_QUOTE_REPORT_DATA_RANGE = 568..632`):

| Field | Offset | Size |
|---|---|---|
| version (=4) / att. key type (=2) / tee_type (=0x81) | 0 / 2 / 4 | 2 / 2 / 4 |
| MRTD | 184 | 48 |
| RTMR0 / 1 / 2 / 3 | 376 / 424 / 472 / 520 | 48 each |
| report_data | 568 | 64 |
| signature_data_len | 632 | 4 |
| signature data (ECDSA sig, attestation key, cert data type 6 + size) | 636 | len |

Lengths are checked strictly: version, key type, TEE type, signature length,
and certification data length must all be consistent. dstack returns the
configfs-tsm buffer, which can carry zero padding after the signature data;
zero padding is tolerated, any non-zero trailing byte is rejected.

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
`Info`, not quote registers. Caveat: RTMR3 includes
`instance-id`, so a redeploy to a new instance gives a new measurement and the
admin must re-register and update the policy. The auditor should also replay
`event_log` to RTMR3 and check `compose-hash` against the published compose.

### Trust statement

- **On-chain (gate, mode 1):** the attestation signer has an admin-registered
  `EnclaveRecord` whose measurement equals the policy's and which has not
  expired. The gate does not verify the TDX quote.
- **Off-chain (anyone):** `verify-enclave` fetches `/attestation`, re-parses
  the quote, recomputes `report_data` from the returned `pubkey` and
  `code_hash`, and checks `measurement_hex` = RTMR3 and `doc_hash_hex` =
  SHA-256(quote). It checks the quote's ECDSA signature against the
  attestation key embedded in the quote, which catches simulator and tampered
  quotes, but it does **not** verify the QE report or the PCK certificate chain
  to Intel's root. Full DCAP verification is done with Phala's trust center or
  https://proof.t16z.com (dcap-qvl) on the `quote_hex`; the admin registers
  only after that, and `doc_hash` lets anyone re-check the same document.
- **Simulator:** quotes are replayed fixtures with patched `report_data`; the
  signature never verifies, and `verify-enclave` prints
  `SIMULATED QUOTE — not hardware-verified`. Local demo only.
- `verify-enclave --send` refuses mainnet (hostname and genesis hash) and
  checks the instruction discriminators against `idl/inquest_gate.json` before
  sending `register_enclave` + `set_enclave_policy(1, measurement)` in one
  transaction. `ADMIN_KEYPAIR` is read only at runtime, never in tests.

### Deploy to Phala Cloud (later)

1. Build and push the image from the repo root, with the commit as code hash:
   `docker build -f enclave/Dockerfile --build-arg INQUEST_CODE_HASH=$(git rev-parse HEAD) -t <registry>/inquest-enclave .`
2. Set `INQUEST_ENCLAVE_IMAGE=<registry>/inquest-enclave@sha256:…` (by digest,
   since the compose hash goes into RTMR3) and put the publisher env in a
   local env file that Phala encrypts client-side.
3. `phala deploy -n inquest-enclave -c enclave/docker-compose.yml -e .env --wait`
4. Verify the quote on the trust center, then
   `verify-enclave --url https://<app>/ --send --rpc <devnet rpc>` with the admin key.

The compose mounts `/var/run/dstack.sock`; on Phala `GetKey` is derived by the
dstack KMS from the app identity, so the same app keeps the same key across
restarts. No secrets are baked into the image.

### Tests

`pnpm --filter @inquest/enclave test`: quote parser against the committed
simulator quote (`test/fixtures/sim-quote.json`, public data) and malformed
inputs, report_data binding, signer derivation, auditor checks, gate
instruction encoding vs the IDL, and the HTTP routes with mocked dstack,
evidence API and chain. `test/simulator.integration.test.ts` runs against a
live simulator when `DSTACK_SIMULATOR_ENDPOINT` is set.
Refresh the fixture with `pnpm --filter @inquest/enclave capture-fixture`.
