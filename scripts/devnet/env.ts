// .devnet/env: non-secret settings written by devnet:setup, read by devnet:demo.
// Key PATHS only (never key bytes), and no API key or pack secret. In enclave mode it
// also records the registered enclave (pubkey, record PDA, measurement, dev-root
// fingerprint, code_hash); the enclave's two secrets live in .devnet/enclave-secrets (0600).
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { formatEnvFile, parseEnvFile, type EnvMap } from "../local/env-file.js";

export const DEVNET_ENV_KEYS = [
  "RPC_URL",
  "RPC_URL_FALLBACK",
  "CLUSTER_GENESIS",
  "SAS_PROGRAM_ID",
  "GATE_PROGRAM_ID",
  "SAS_CREDENTIAL",
  "SAS_SCHEMA",
  "GATE_CONFIG",
  "ADMIN_KEYPAIR",
  "PUBLISHER_KEYPAIR",
  "CALLER_KEYPAIR",
] as const;

/** Written (all of them) only when the gate runs in enclave mode 1 (pnpm devnet:setup --enclave-url). */
export const DEVNET_ENCLAVE_ENV_KEYS = [
  "INQUEST_SIGNER",
  "ENCLAVE_URL",
  "ENCLAVE_PUBKEY",
  "ENCLAVE_RECORD",
  "ENCLAVE_MEASUREMENT",
  "ENCLAVE_TRUST_ROOT_FINGERPRINT",
  "INQUEST_CODE_HASH",
  "ENCLAVE_DATA_DIR",
] as const;

export type DevnetEnvKey = (typeof DEVNET_ENV_KEYS)[number] | (typeof DEVNET_ENCLAVE_ENV_KEYS)[number];
const OPTIONAL: ReadonlySet<string> = new Set(["RPC_URL_FALLBACK"]);
const ALL: readonly string[] = [...DEVNET_ENV_KEYS, ...DEVNET_ENCLAVE_ENV_KEYS];

export const isEnclaveEnv = (env: Record<string, string | undefined>): boolean => env.INQUEST_SIGNER === "enclave";

export function formatDevnetEnv(vars: Partial<Record<DevnetEnvKey, string>>): string {
  const extra = Object.keys(vars).filter((k) => !ALL.includes(k));
  if (extra.length) throw new Error(`refusing to write unexpected keys to .devnet/env: ${extra.join(", ")}`);
  const enclave = DEVNET_ENCLAVE_ENV_KEYS.some((k) => vars[k]);
  if (enclave && vars.INQUEST_SIGNER !== "enclave") throw new Error(".devnet/env: enclave keys need INQUEST_SIGNER=enclave");
  const out: EnvMap = {};
  for (const k of [...DEVNET_ENV_KEYS, ...(enclave ? DEVNET_ENCLAVE_ENV_KEYS : [])]) {
    const v = vars[k];
    if (v) out[k] = v;
    else if (!OPTIONAL.has(k)) throw new Error(`.devnet/env needs ${k}`);
  }
  return formatEnvFile(
    out,
    "INQUEST devnet settings (pnpm devnet:setup). Not secret: key file PATHS only" +
      (enclave ? ";\nenclave mode: the registered enclave (its two secrets are in .devnet/enclave-secrets)." : "."),
  );
}

/**
 * A key path as written to .devnet/env: absolute (or ~/...), so the file means the same from the
 * repo root (devnet:demo) and from web/ (the web UI reads it through INQUEST_ENV_FILE).
 */
export function portableKeyPath(p: string, cwd: string): string {
  return p === "~" || p.startsWith("~/") || isAbsolute(p) ? p : resolve(cwd, p);
}

/** What the web UI needs to run CHAIN_MODE=chain against this .devnet/env (docs/devnet.md). */
export const WEB_DEVNET_HINT = [
  "web UI on this cluster: in web/.env.local set",
  "  CHAIN_MODE=chain",
  "  INQUEST_ENV_FILE=../.devnet/env    # RPC_URL, SAS_CREDENTIAL, SAS_SCHEMA, GATE_PROGRAM_ID, PUBLISHER_KEYPAIR, CALLER_KEYPAIR",
  "  API_KEY=<your evidence API key>    # never in .devnet/env; run the evidence API with the same key",
].join("\n");

/** Enclave mode: .devnet/env also brings ENCLAVE_URL and ENCLAVE_RECORD; the two secrets come from .devnet/enclave-secrets. */
export const WEB_DEVNET_ENCLAVE_HINT = [
  "web UI on this cluster (enclave mode): in web/.env.local set",
  "  CHAIN_MODE=chain",
  "  INQUEST_ENV_FILE=../.devnet/env    # + ENCLAVE_URL, ENCLAVE_RECORD (passed to require_verified in mode 1)",
  "  PUBLISH_MODE=enclave",
  "  EVIDENCE_API_URL=<ENCLAVE_URL>     # the enclave serves /packs, /run, /report, /proof",
  "  API_KEY=<API_KEY from .devnet/enclave-secrets>",
  "  ENCLAVE_PUBLISH_TOKEN=<ENCLAVE_PUBLISH_TOKEN from .devnet/enclave-secrets>",
].join("\n");

export function readDevnetEnv(path: string): EnvMap {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`no ${path}; run \`pnpm devnet:setup\` first`);
  }
  const env = parseEnvFile(text);
  const need = [...DEVNET_ENV_KEYS, ...(isEnclaveEnv(env) ? DEVNET_ENCLAVE_ENV_KEYS : [])];
  const missing = need.filter((k) => !OPTIONAL.has(k) && !env[k]);
  if (missing.length) throw new Error(`${path} is missing ${missing.join(", ")}; re-run \`pnpm devnet:setup\``);
  return env;
}
