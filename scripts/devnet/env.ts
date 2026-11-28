// .devnet/env: non-secret settings written by devnet:setup, read by devnet:demo.
// Key PATHS only (never key bytes), and no API key or pack secret.
import { readFileSync } from "node:fs";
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
export type DevnetEnvKey = (typeof DEVNET_ENV_KEYS)[number];
const OPTIONAL: ReadonlySet<DevnetEnvKey> = new Set(["RPC_URL_FALLBACK"]);

export function formatDevnetEnv(vars: Partial<Record<DevnetEnvKey, string>>): string {
  const extra = Object.keys(vars).filter((k) => !(DEVNET_ENV_KEYS as readonly string[]).includes(k));
  if (extra.length) throw new Error(`refusing to write unexpected keys to .devnet/env: ${extra.join(", ")}`);
  const out: EnvMap = {};
  for (const k of DEVNET_ENV_KEYS) {
    const v = vars[k];
    if (v) out[k] = v;
    else if (!OPTIONAL.has(k)) throw new Error(`.devnet/env needs ${k}`);
  }
  return formatEnvFile(out, "INQUEST devnet settings (pnpm devnet:setup). Not secret: key file PATHS only.");
}

export function readDevnetEnv(path: string): EnvMap {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`no ${path}; run \`pnpm devnet:setup\` first`);
  }
  const env = parseEnvFile(text);
  const missing = DEVNET_ENV_KEYS.filter((k) => !OPTIONAL.has(k) && !env[k]);
  if (missing.length) throw new Error(`${path} is missing ${missing.join(", ")}; re-run \`pnpm devnet:setup\``);
  return env;
}
