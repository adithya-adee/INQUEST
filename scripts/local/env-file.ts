// .localnet/env: plain KEY=value lines (dotenv-compatible, `source`-able from sh).
// Values are restricted to a safe charset so no quoting or escaping is ever needed.
import { readFileSync } from "node:fs";

const KEY_RE = /^[A-Z][A-Z0-9_]*$/;
const VALUE_RE = /^[A-Za-z0-9_./:@+=,-]*$/;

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

export type EnvMap = Record<string, string>;

export function formatEnvFile(vars: EnvMap, header?: string): string {
  const lines: string[] = [];
  if (header) for (const h of header.split("\n")) lines.push(`# ${h}`);
  for (const [k, v] of Object.entries(vars)) {
    if (!KEY_RE.test(k)) throw new Error(`invalid env key ${JSON.stringify(k)}`);
    if (!VALUE_RE.test(v)) throw new Error(`env value for ${k} has unsafe characters: ${JSON.stringify(v)}`);
    lines.push(`${k}=${v}`);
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
    const v = line.slice(eq + 1);
    if (!KEY_RE.test(k)) throw new Error(`env line ${i + 1}: invalid key ${JSON.stringify(k)}`);
    if (!VALUE_RE.test(v)) throw new Error(`env line ${i + 1}: unsafe value for ${k}`);
    out[k] = v;
  }
  return out;
}

export function assertRequiredEnv(env: EnvMap): void {
  const missing = REQUIRED_ENV_KEYS.filter((k) => !env[k]);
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
