#!/usr/bin/env bash
# Local TEE environment for the INQUEST enclave:
#   dstack guest-agent simulator (upstream, 127.0.0.1:${DSTACK_SIM_PORT:-8090})
#   + local Quoting Service with a dev root of trust (enclave/src/dev-qe, 127.0.0.1:${ENCLAVE_QE_PORT:-8091})
#
#   enclave/scripts/simulator.sh build    clone upstream dstack at a pinned rev and build the simulator
#   enclave/scripts/simulator.sh start    start both; prints the env to export
#   enclave/scripts/simulator.sh stop
#   enclave/scripts/simulator.sh status
#
# Then: export DSTACK_SIMULATOR_ENDPOINT=http://127.0.0.1:8090
#       export ENCLAVE_QE_URL=http://127.0.0.1:8091
#       export ENCLAVE_TRUST_ROOTS=<repo>/.dstack/dev-pki/root.cert.pem
#
# Upstream (https://github.com/Dstack-TEE/dstack, sdk/simulator) builds with
# `./build.sh` and listens on ./dstack.sock. Its guest-agent links
# sev-snp-attest, which only compiles on Linux, so on macOS we build and run
# it in a Linux container (Docker / OrbStack) and expose the v0 API over TCP
# instead of a unix socket. On Linux, set DSTACK_SIM_NATIVE=1 to build and run
# it directly (socket at .dstack/run/dstack.sock).
#
# Everything lives in <repo>/.dstack/ (gitignored). Nothing is committed.
# The simulator replays a captured TDX quote with report_data patched in; the
# Quoting Service re-signs it under the dev PKI in .dstack/dev-pki/ (created
# on first start), so quotes verify against the INQUEST local dev root.
set -euo pipefail

DSTACK_REPO="https://github.com/Dstack-TEE/dstack.git"
DSTACK_REV="b43a8a4b376a6b4ae9f4ac458aaa13aada2b5724" # main @ 2026-11-27
RUST_IMAGE="rust:1.92-bookworm"
CONTAINER="inquest-dstack-sim"
PORT="${DSTACK_SIM_PORT:-8090}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DIR="$ROOT/.dstack"
SRC="$DIR/src"
BIN="$DIR/bin"
RUN="$DIR/run"
QE_DIR="$DIR/qe"
QE_PORT="${ENCLAVE_QE_PORT:-8091}"
PKI_DIR="${ENCLAVE_DEV_PKI_DIR:-$DIR/dev-pki}"

fetch() {
  mkdir -p "$DIR"
  if [[ ! -d "$SRC/.git" ]]; then
    git clone --filter=blob:none "$DSTACK_REPO" "$SRC"
  fi
  if [[ "$(git -C "$SRC" rev-parse HEAD)" != "$DSTACK_REV" ]]; then
    git -C "$SRC" fetch --depth 1 origin "$DSTACK_REV"
    git -C "$SRC" checkout --detach "$DSTACK_REV"
  fi
}

build() {
  fetch
  mkdir -p "$BIN"
  if [[ "${DSTACK_SIM_NATIVE:-0}" == "1" ]]; then
    (cd "$SRC/sdk/simulator" && ./build.sh)
    cp "$SRC/sdk/simulator/dstack-simulator" "$BIN/dstack-simulator"
  else
    docker run --rm \
      -v "$SRC:/src" -v "$BIN:/out" \
      -v inquest-dstack-cargo:/usr/local/cargo/registry \
      -v inquest-dstack-target:/target \
      -e CARGO_TARGET_DIR=/target -w /src \
      "$RUST_IMAGE" bash -euc '
        export RUSTUP_TOOLCHAIN="$(rustup show active-toolchain 2>/dev/null | cut -d" " -f1 || true)"
        [ -n "$RUSTUP_TOOLCHAIN" ] || export RUSTUP_TOOLCHAIN=stable
        apt-get update -qq && apt-get install -y -qq protobuf-compiler >/dev/null
        cargo build --manifest-path dstack/Cargo.toml --release -p dstack-guest-agent-simulator
        cp /target/release/dstack-simulator /out/dstack-simulator'
  fi
  echo "built $BIN/dstack-simulator (dstack $DSTACK_REV)"
}

prepare_run() {
  [[ -x "$BIN/dstack-simulator" ]] || { echo "simulator not built; run: $0 build" >&2; exit 1; }
  rm -rf "$RUN" && mkdir -p "$RUN"
  cp "$SRC/sdk/simulator/"{app-compose.json,appkeys.json,attestation.bin,sys-config.json} "$RUN/"
  # Upstream dstack.toml is compiled in as the default; this file overrides it.
  if [[ "${DSTACK_SIM_NATIVE:-0}" == "1" ]]; then
    printf '[internal]\naddress = "unix:%s/dstack.sock"\nreuse = true\n' "$RUN" >"$RUN/override.toml"
  else
    printf '[internal]\naddress = "0.0.0.0"\nport = %s\nreuse = false\n' "$PORT" >"$RUN/override.toml"
  fi
}

qe_start() {
  qe_stop
  if curl -fsS -o /dev/null "http://127.0.0.1:$QE_PORT/health" 2>/dev/null; then
    echo "port $QE_PORT already serves a quoting service not started by this script; stop it first" >&2
    exit 1
  fi
  mkdir -p "$QE_DIR"
  (cd "$ROOT/enclave" || exit 1
    ENCLAVE_QE_PORT="$QE_PORT" ENCLAVE_DEV_PKI_DIR="$PKI_DIR" \
    nohup node --import tsx src/dev-qe/main.ts >"$QE_DIR/dev-qe.log" 2>&1 & echo $! >"$QE_DIR/pid")
  for _ in $(seq 1 50); do
    curl -fsS -o /dev/null "http://127.0.0.1:$QE_PORT/health" 2>/dev/null && break
    sleep 0.2
  done
  if ! curl -fsS -o /dev/null "http://127.0.0.1:$QE_PORT/health"; then
    echo "quoting service failed to start:" >&2
    tail -n 50 "$QE_DIR/dev-qe.log" >&2 || true
    exit 1
  fi
  echo "export ENCLAVE_QE_URL=http://127.0.0.1:$QE_PORT"
  echo "export ENCLAVE_TRUST_ROOTS=$PKI_DIR/root.cert.pem"
}

# Kill the process in pid file $1 only if its command line contains $2
# (a stale pid file may point at an unrelated process after a reboot).
kill_ours() {
  local file="$1" marker="$2" pid cmd
  [[ -f "$file" ]] || return 0
  pid="$(cat "$file")"
  if [[ "$pid" =~ ^[0-9]+$ ]] && cmd="$(ps -p "$pid" -o command= 2>/dev/null)" && [[ "$cmd" == *"$marker"* ]]; then
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 25); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
  elif [[ -n "${cmd:-}" ]]; then
    echo "not killing pid $pid: not ours ($cmd)" >&2
  fi
  rm -f "$file"
}

qe_stop() {
  kill_ours "$QE_DIR/pid" "src/dev-qe/main.ts"
}

sim_up() {
  if [[ "${DSTACK_SIM_NATIVE:-0}" == "1" ]]; then
    [[ -S "$RUN/dstack.sock" ]]
  else
    curl -fsS -o /dev/null "http://127.0.0.1:$PORT/Version" -X POST -H 'content-type: application/json' -d '{}' 2>/dev/null
  fi
}

wait_sim() {
  for _ in $(seq 1 50); do
    sim_up && return 0
    sleep 0.2
  done
  echo "dstack simulator did not come up; last log lines:" >&2
  if [[ "${DSTACK_SIM_NATIVE:-0}" == "1" ]]; then
    tail -n 50 "$RUN/simulator.log" >&2 || true
  else
    docker logs --tail 50 "$CONTAINER" >&2 || true
  fi
  exit 1
}

start() {
  stop # never leave a previous instance (or its pid file) behind
  prepare_run
  if [[ "${DSTACK_SIM_NATIVE:-0}" == "1" ]]; then
    (cd "$RUN" || exit 1
      nohup "$BIN/dstack-simulator" -c "$RUN/override.toml" >"$RUN/simulator.log" 2>&1 & echo $! >"$RUN/pid")
    wait_sim
    echo "export DSTACK_SIMULATOR_ENDPOINT=$RUN/dstack.sock"
  else
    docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
    docker run -d --name "$CONTAINER" \
      -p "127.0.0.1:$PORT:$PORT" \
      -v "$BIN:/sim/bin:ro" -v "$RUN:/sim/run" -w /sim/run \
      "$RUST_IMAGE" /sim/bin/dstack-simulator -c /sim/run/override.toml >/dev/null
    wait_sim
    echo "export DSTACK_SIMULATOR_ENDPOINT=http://127.0.0.1:$PORT"
  fi
  qe_start
}

stop() {
  qe_stop
  if [[ "${DSTACK_SIM_NATIVE:-0}" == "1" ]]; then
    kill_ours "$RUN/pid" "dstack-simulator"
    rm -f "$RUN/"*.sock
  else
    docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  fi
}

status() {
  local rc=0
  printf "dstack simulator: "
  if ! curl -fsS -X POST -H 'content-type: application/json' -d '{}' "http://127.0.0.1:$PORT/Version"; then
    printf "down"
    rc=1
  fi
  printf "\nquoting service:  "
  if ! curl -fsS "http://127.0.0.1:$QE_PORT/root" | grep -o '"fingerprint":"[^"]*"'; then
    echo "down"
    rc=1
  fi
  return $rc
}

case "${1:-}" in
  build) build ;;
  start) start ;;
  stop) stop ;;
  status) status ;;
  *) echo "usage: $0 build|start|stop|status" >&2; exit 2 ;;
esac
