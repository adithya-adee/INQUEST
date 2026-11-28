// Fixed locations of the local demo stack. Everything lives under .localnet/
// (git-ignored) and is thrown away by `pnpm local:down` / the next `local:up`.
import { fileURLToPath } from "node:url";
import { join } from "node:path";

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const LOCALNET_DIR = join(REPO_ROOT, ".localnet");

export const PATHS = {
  ledger: join(LOCALNET_DIR, "ledger"),
  keys: join(LOCALNET_DIR, "keys"),
  logs: join(LOCALNET_DIR, "logs"),
  data: join(LOCALNET_DIR, "data"),
  /** Enclave mode: the enclave's sealed pack storage (ciphertext only). */
  enclaveData: join(LOCALNET_DIR, "enclave-data"),
  env: join(LOCALNET_DIR, "env"),
  pids: join(LOCALNET_DIR, "pids.json"),
  state: join(LOCALNET_DIR, "demo-state.json"),
  sasSo: join(REPO_ROOT, "programs/gate/tests/fixtures/sas.so"),
  gateSo: join(REPO_ROOT, "target/deploy/inquest_gate.so"),
  idl: join(REPO_ROOT, "idl/inquest_gate.json"),
  packs: join(REPO_ROOT, "fixtures/packs"),
} as const;

/** Key files are named `<role>.json` (no keypair suffix on purpose). */
export const KEY_ROLES = ["admin", "publisher", "caller"] as const;
export type KeyRole = (typeof KEY_ROLES)[number];
export const keyPath = (role: KeyRole): string => join(PATHS.keys, `${role}.json`);

export const LOCAL_HOST = "127.0.0.1";
export const RPC_PORT = 8899;
export const RPC_URL = `http://${LOCAL_HOST}:${RPC_PORT}`;
export const DEFAULT_API_PORT = 8000;

export const DEMO_ASSET_ID = "INQ-IN-2026-0001";
