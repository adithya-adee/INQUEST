// .localnet/env: plain KEY=value lines (dotenv-compatible, `source`-able from sh).
// Safe-charset values are written bare; anything else (spaces, ~, %, ?, ...) is
// single-quoted, which sh and dotenv both read literally. Single quotes, newlines
// and NUL are refused because they cannot be represented in that form.
import { readFileSync } from "node:fs";

const KEY_RE = /^[A-Z][A-Z0-9_]*$/;
const VALUE_RE = /^[A-Za-z0-9_./:@+=,-]*$/;
const UNQUOTABLE_RE = /['\n\r\0]/;

/** Throws if a value can't be written to the env file. Call before starting anything. */
export function assertEnvValue(k: string, v: string): void {
  if (!KEY_RE.test(k)) throw new Error(`invalid env key ${JSON.stringify(k)}`);
  if (UNQUOTABLE_RE.test(v)) throw new Error(`env value for ${k} contains a quote or newline: ${JSON.stringify(v)}`);
}

function encodeValue(v: string): string {
  return VALUE_RE.test(v) ? v : `'${v}'`;
}

/** Keys every local stack env file must contain (read by the demo, publisher, cli and replay). */
export const REQUIRED_ENV_KEYS = [
  "RPC_URL",
  "SAS_CREDENTIAL",
  "SAS_SCHEMA",
  "GATE_PROGRAM_ID",
  "ADMIN_KEYPAIR",
  "PUBLISHER_KEYPAIR",
  "CALLER_KEYPAIR",
  "API_KEY",
  "PACK_SECRET_KEY",
  "EVIDENCE_API_URL",
  "INQUEST_CODE_HASH",
] as const;

/**
 * Enclave mode (ENCLAVE_URL set): the enclave holds packs in sealed storage, so
 * there is no PACK_SECRET_KEY; the enclave keys are required instead.
 */
export const ENCLAVE_ENV_KEYS = [
  ...REQUIRED_ENV_KEYS.filter((k) => k !== "PACK_SECRET_KEY"),
  "ENCLAVE_URL",
  "ENCLAVE_PUBKEY",
  "ENCLAVE_RECORD",
  "ENCLAVE_PUBLISH_TOKEN",
] as const;

export type EnvMap = Record<string, string>;

export function formatEnvFile(vars: EnvMap, header?: string): string {
  const lines: string[] = [];
  if (header) for (const h of header.split("\n")) lines.push(`# ${h}`);
  for (const [k, v] of Object.entries(vars)) {
    assertEnvValue(k, v);
    lines.push(`${k}=${encodeValue(v)}`);
  }
  return lines.join("\n") + "\n";
}

export function parseEnvFile(text: string): EnvMap {
  const out: EnvMap = {};
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) throw new Error(`env line ${i + 1}: expected KEY=value`);
    const k = line.slice(0, eq);
    const value = line.slice(eq + 1);
    if (!KEY_RE.test(k)) throw new Error(`env line ${i + 1}: invalid key ${JSON.stringify(k)}`);
    let v: string;
    if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) v = value.slice(1, -1);
    else if (VALUE_RE.test(value)) v = value;
    else throw new Error(`env line ${i + 1}: unsafe value for ${k}`);
    if (UNQUOTABLE_RE.test(v)) throw new Error(`env line ${i + 1}: unsafe value for ${k}`);
    out[k] = v;
  }
  return out;
}

export function assertRequiredEnv(env: EnvMap): void {
  const required: readonly string[] = env.ENCLAVE_URL ? ENCLAVE_ENV_KEYS : REQUIRED_ENV_KEYS;
  const missing = required.filter((k) => !env[k]);
  if (missing.length) throw new Error(`local env is missing ${missing.join(", ")}`);
}

export function readEnvFile(path: string): EnvMap {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`no local stack env at ${path}; run \`pnpm local:up\` first`);
  }
  const env = parseEnvFile(text);
  assertRequiredEnv(env);
  return env;
}
