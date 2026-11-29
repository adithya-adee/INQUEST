// Render.com "TEE server" (docs/render.md): the checks and file preparation the
// supervisor (src/bin/render.ts) runs before it starts anything. Pure where it can be;
// file access goes through `dir` arguments so tests use scratch directories.
//
// Inputs:
//   env           PORT (Render sets it, default 10000), RPC_URL, SAS_CREDENTIAL, SAS_SCHEMA,
//                 API_KEY, ENCLAVE_PUBLISH_TOKEN, [GATE_PROGRAM_ID], [RPC_WS_URL],
//                 [ENCLAVE_WRITE_REQUIRES_API_KEY=1], [INQUEST_CODE_HASH], RENDER_GIT_COMMIT
//   secret files  <RENDER_SECRETS_DIR=/etc/secrets>/enclave-appkeys.json (private app keys) and
//                 dev-pki-<name> for each dev PKI file (flat names: Render secret files have no dirs)
//   image files   <DSTACK_SIM_ASSETS=/opt/dstack-simulator>/{dstack-simulator, app-compose.json,
//                 attestation.bin, sys-config.json, upstream-public-appkeys.json}, /app/CODE_HASH
//
// Never logs or returns secret values: errors name variables and files, not their contents.
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { address } from "@solana/kit";
import { AppKeysError, PUBLIC_SIMULATOR_PUBKEY, checkAppKeysFile, type AppKeysCheck } from "./appkeys.js";
import { fingerprintOf } from "./dcap.js";
import { DEV_PKI_FILES, DevPkiError, readDevPki, type DevPki } from "./dev-qe/pki.js";
import { writeAuthFromEnv } from "./write-auth.js";

export const DEFAULT_RENDER_PORT = 10000;
/** = server.ts MIN_SECRET_LEN (not imported: it would pull the publisher into the supervisor; a test pins it). */
export const MIN_SECRET_LEN = 16;
export const DEFAULT_SECRETS_DIR = "/etc/secrets";
export const DEFAULT_SIM_ASSETS = "/opt/dstack-simulator";
export const DEFAULT_CODE_HASH_FILE = "/app/CODE_HASH";
/** Inside the container only; never exposed (Render routes only $PORT). */
export const RENDER_QE_PORT = 8091;

export const APPKEYS_SECRET = "enclave-appkeys.json";
export const DEV_PKI_SECRET_PREFIX = "dev-pki-";
/** Secret file name for each dev PKI file: dev-pki-root.cert.pem, ... */
export const DEV_PKI_SECRETS = DEV_PKI_FILES.map((f) => `${DEV_PKI_SECRET_PREFIX}${f}`);
export const SIM_RUN_FILES = ["app-compose.json", "attestation.bin", "sys-config.json"] as const;
export const SIM_BINARY = "dstack-simulator";
export const UPSTREAM_APPKEYS = "upstream-public-appkeys.json";

export class RenderConfigError extends Error {
  override name = "RenderConfigError";
}

export interface RenderConfig {
  port: number;
  codeHash: string;
  /** Where the code hash came from (for the startup log). */
  codeHashSources: string[];
  rpcHost: string;
  secretsDir: string;
  simAssets: string;
  dataDir: string;
  requireApiKeyForWrites: boolean;
  /** Values that must never appear in logs. */
  secrets: string[];
  env: NodeJS.ProcessEnv;
}

const HEX40 = /^[0-9a-f]{40}$/;

/**
 * code_hash = the commit the image was built from. Every source that is present must agree:
 * INQUEST_CODE_HASH (env), RENDER_GIT_COMMIT (env; Render sets it at build and run time) and
 * the file baked at build time. At least one is required.
 */
export function resolveCodeHash(env: NodeJS.ProcessEnv, baked: string | undefined): { codeHash: string; sources: string[] } {
  const found: [string, string][] = [];
  for (const k of ["INQUEST_CODE_HASH", "RENDER_GIT_COMMIT"] as const) {
    const v = env[k]?.trim();
    if (v) found.push([k, v]);
  }
  const b = baked?.trim();
  if (b) found.push(["image CODE_HASH", b]);
  if (!found.length) {
    throw new RenderConfigError("no code hash: Render sets RENDER_GIT_COMMIT; elsewhere set INQUEST_CODE_HASH=$(git rev-parse HEAD) or build with --build-arg INQUEST_CODE_HASH");
  }
  for (const [k, v] of found) if (!HEX40.test(v)) throw new RenderConfigError(`${k} must be a 40-char lowercase hex git commit, got ${JSON.stringify(v)}`);
  const distinct = new Set(found.map(([, v]) => v));
  if (distinct.size > 1) {
    throw new RenderConfigError(`code hash sources disagree: ${found.map(([k, v]) => `${k}=${v}`).join(", ")}; the image must run the commit it was built from`);
  }
  return { codeHash: found[0]![1], sources: found.map(([k]) => k) };
}

/** PORT -> number (Render's default 10000). Must not collide with the in-container Quoting Service. */
export function renderPort(env: NodeJS.ProcessEnv): number {
  const raw = env.PORT?.trim();
  if (!raw) return DEFAULT_RENDER_PORT;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(n) || n < 1 || n > 65535) throw new RenderConfigError(`invalid PORT ${JSON.stringify(raw)}`);
  if (n === RENDER_QE_PORT) throw new RenderConfigError(`PORT ${n} is reserved for the in-container Quoting Service`);
  return n;
}

/** The host of an RPC URL, for logs (the path or query may carry a provider API key). */
export function rpcHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "<unparseable URL>";
  }
}

/** Every substring worth redacting from an RPC URL: the URL itself, its path, query and credentials. */
export function rpcSecrets(url: string): string[] {
  const out = [url];
  try {
    const u = new URL(url);
    if (u.username) out.push(u.username);
    if (u.password) out.push(u.password);
    for (const seg of u.pathname.split("/")) if (seg.length >= 8) out.push(seg);
    for (const v of u.searchParams.values()) if (v.length >= 8) out.push(v);
    if (u.search.length > 1) out.push(u.search.slice(1));
  } catch {
    /* the whole URL is already listed */
  }
  return out;
}

/** Replace every occurrence of any secret with [redacted] (longest first, so substrings do not leak). */
export function redactor(secrets: readonly string[]): (s: string) => string {
  const list = [...new Set(secrets.filter((s) => s.length >= 6))].sort((a, b) => b.length - a.length);
  return (s) => {
    let out = s;
    for (const x of list) out = out.split(x).join("[redacted]");
    return out;
  };
}

const required = (env: NodeJS.ProcessEnv, k: string, missing: string[]): string => {
  const v = env[k]?.trim();
  if (!v) missing.push(k);
  return v ?? "";
};

/** Validate the environment (no secret files yet). Lists every missing variable at once. */
export function renderConfig(env: NodeJS.ProcessEnv, bakedCodeHash?: string): RenderConfig {
  const missing: string[] = [];
  const rpcUrl = required(env, "RPC_URL", missing);
  const credential = required(env, "SAS_CREDENTIAL", missing);
  const schema = required(env, "SAS_SCHEMA", missing);
  const apiKey = required(env, "API_KEY", missing);
  const token = required(env, "ENCLAVE_PUBLISH_TOKEN", missing);
  if (missing.length) throw new RenderConfigError(`missing environment variables: ${missing.join(", ")} (docs/render.md)`);

  for (const [k, v] of [
    ["API_KEY", apiKey],
    ["ENCLAVE_PUBLISH_TOKEN", token],
  ] as const) {
    if (v.length < MIN_SECRET_LEN || /\s/.test(v)) throw new RenderConfigError(`${k} must be at least ${MIN_SECRET_LEN} non-space characters (openssl rand -hex 32)`);
  }
  if (apiKey === token) throw new RenderConfigError("API_KEY and ENCLAVE_PUBLISH_TOKEN must differ");
  let u: URL;
  try {
    u = new URL(rpcUrl);
  } catch {
    throw new RenderConfigError("RPC_URL is not a URL");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new RenderConfigError(`RPC_URL must be http(s), got ${u.protocol}`);
  if (/mainnet/i.test(u.host)) throw new RenderConfigError(`RPC_URL host ${u.host} looks like mainnet; INQUEST runs on devnet/localnet only`);
  for (const [k, v] of [
    ["SAS_CREDENTIAL", credential],
    ["SAS_SCHEMA", schema],
    ["GATE_PROGRAM_ID", env.GATE_PROGRAM_ID?.trim()],
  ] as const) {
    if (!v) continue;
    try {
      address(v);
    } catch {
      throw new RenderConfigError(`${k} is not a base58 Solana address`);
    }
  }
  const { codeHash, sources } = resolveCodeHash(env, bakedCodeHash);
  const writes = env.ENCLAVE_WRITE_REQUIRES_API_KEY?.trim() ? env.ENCLAVE_WRITE_REQUIRES_API_KEY : "1";
  let requireApiKeyForWrites: boolean;
  try {
    requireApiKeyForWrites = writeAuthFromEnv({ ENCLAVE_WRITE_REQUIRES_API_KEY: writes });
  } catch (e) {
    throw new RenderConfigError((e as Error).message);
  }
  const ws = env.RPC_WS_URL?.trim();
  return {
    port: renderPort(env),
    codeHash,
    codeHashSources: sources,
    rpcHost: rpcHost(rpcUrl),
    secretsDir: env.RENDER_SECRETS_DIR?.trim() || DEFAULT_SECRETS_DIR,
    simAssets: env.DSTACK_SIM_ASSETS?.trim() || DEFAULT_SIM_ASSETS,
    dataDir: env.ENCLAVE_DATA_DIR?.trim() || "/data",
    requireApiKeyForWrites,
    secrets: [apiKey, token, ...rpcSecrets(rpcUrl), ...(ws ? rpcSecrets(ws) : [])],
    env,
  };
}

export interface SecretFiles {
  appkeysPath: string;
  appkeys: AppKeysCheck;
  pki: DevPki;
  /** sha256:… of the dev root (what devnet:setup verifies the quote against). */
  rootFingerprint: string;
}

/**
 * Read and check the secret files. Refuses the public upstream app keys (as
 * `simulator.sh start --devnet` does) and a missing or broken dev PKI: it never generates
 * one, because a new root changes the trust-root fingerprint registered on devnet.
 */
export function loadSecretFiles(secretsDir: string, simAssets: string): SecretFiles {
  const appkeysPath = join(secretsDir, APPKEYS_SECRET);
  if (!existsSync(appkeysPath)) {
    throw new RenderConfigError(
      `secret file ${APPKEYS_SECRET} is missing (${appkeysPath}). Upload your private app keys as a Render Secret File ` +
        "named enclave-appkeys.json (pnpm enclave:appkeys --out <path> creates one). The public upstream keys are never used.",
    );
  }
  const upstream = join(simAssets, UPSTREAM_APPKEYS);
  let appkeys: AppKeysCheck;
  try {
    appkeys = checkAppKeysFile(appkeysPath, existsSync(upstream) ? upstream : undefined);
  } catch (e) {
    throw new RenderConfigError(`${APPKEYS_SECRET}: ${e instanceof AppKeysError ? e.message : "unreadable"}`);
  }
  if (appkeys.public) {
    throw new RenderConfigError(
      `refusing: ${APPKEYS_SECRET} holds the PUBLIC upstream dstack simulator app keys (signer ${PUBLIC_SIMULATOR_PUBKEY}); ` +
        "anyone can derive the enclave's signing and storage keys from them. Generate private ones: pnpm enclave:appkeys --out <path outside the repo>",
    );
  }
  const absent = DEV_PKI_SECRETS.filter((f) => !existsSync(join(secretsDir, f)));
  if (absent.length) {
    throw new RenderConfigError(
      `dev PKI secret files missing: ${absent.join(", ")}. Upload every file of your ENCLAVE_DEV_PKI_DIR as dev-pki-<name>; ` +
        "a new PKI is never generated here (its root fingerprint is registered on devnet).",
    );
  }
  let pki: DevPki;
  try {
    pki = readDevPki((f) => readFileSync(join(secretsDir, `${DEV_PKI_SECRET_PREFIX}${f}`)));
  } catch (e) {
    throw new RenderConfigError(`dev PKI: ${e instanceof DevPkiError ? e.message.replace(/(^|\s)([\w.-]+\.pem)/g, `$1${DEV_PKI_SECRET_PREFIX}$2`) : "unreadable"}`);
  }
  return { appkeysPath, appkeys, pki, rootFingerprint: fingerprintOf(pki.root.cert) };
}

/** override.toml for the simulator: v1 API on a unix socket in the run dir, fewer workers, warnings only. */
export function simulatorOverride(runDir: string): string {
  return [
    "[default]",
    "workers = 2",
    'log_level = "warn"',
    "",
    "[internal]",
    `address = "unix:${runDir}/dstack.sock"`,
    "reuse = true",
    "",
  ].join("\n");
}

/** Fill `runDir` (empty, 0700) like simulator.sh prepare_run: upstream run files + the private app keys (0600). */
export function prepareSimulatorRun(simAssets: string, appkeysPath: string, runDir: string): { socket: string; binary: string } {
  const binary = join(simAssets, SIM_BINARY);
  for (const f of [SIM_BINARY, ...SIM_RUN_FILES]) {
    if (!existsSync(join(simAssets, f))) throw new RenderConfigError(`simulator asset ${f} missing in ${simAssets} (image built without stage 1?)`);
  }
  for (const f of SIM_RUN_FILES) copyFileSync(join(simAssets, f), join(runDir, f));
  writeFileSync(join(runDir, "appkeys.json"), readFileSync(appkeysPath), { mode: 0o600 });
  chmodSync(join(runDir, "appkeys.json"), 0o600);
  writeFileSync(join(runDir, "override.toml"), simulatorOverride(runDir));
  return { socket: join(runDir, "dstack.sock"), binary };
}

/** The enclave child's environment: an allowlist (no secret file paths), wired to the in-container simulator and QE. */
export function enclaveChildEnv(cfg: RenderConfig, socket: string, qePort: number = RENDER_QE_PORT): Record<string, string> {
  const e = cfg.env;
  const out: Record<string, string> = {
    PATH: e.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: e.HOME ?? "/home/node",
    NODE_ENV: e.NODE_ENV ?? "production",
    NODE_OPTIONS: e.ENCLAVE_NODE_OPTIONS?.trim() || "--max-old-space-size=256",
    INQUEST_CODE_HASH: cfg.codeHash,
    ENCLAVE_HOST: "0.0.0.0",
    ENCLAVE_PORT: String(cfg.port),
    ENCLAVE_DATA_DIR: cfg.dataDir,
    ENCLAVE_WRITE_REQUIRES_API_KEY: cfg.requireApiKeyForWrites ? "1" : "0",
    DSTACK_SIMULATOR_ENDPOINT: socket,
    ENCLAVE_QE_URL: `http://127.0.0.1:${qePort}`,
  };
  for (const k of ["RPC_URL", "RPC_WS_URL", "SAS_CREDENTIAL", "SAS_SCHEMA", "GATE_PROGRAM_ID", "API_KEY", "ENCLAVE_PUBLISH_TOKEN", "TMPDIR"]) {
    const v = e[k]?.trim();
    if (v) out[k] = v;
  }
  return out;
}
