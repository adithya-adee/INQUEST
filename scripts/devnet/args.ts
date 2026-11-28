// Arguments, environment and key loading for `pnpm devnet:setup` / `devnet:demo`
// (pure except loadRoleKeys, which reads the key FILES named by env vars and
// never echoes their contents).
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { KeyPairSigner } from "@solana/kit";
import { expandHome, loadKeypairFromEnv } from "@inquest/publisher";
import { GENESIS_RE, MAINNET_GENESIS, assertRpcUrl } from "./cluster.js";

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const DEVNET_DIR = join(REPO_ROOT, ".devnet");
export const DEVNET_PATHS = {
  env: join(DEVNET_DIR, "env"),
  state: join(DEVNET_DIR, "state.json"),
  links: join(DEVNET_DIR, "links.md"),
  /** ENCLAVE_PUBLISH_TOKEN + API_KEY for the local enclave (mode 0600). */
  secrets: join(DEVNET_DIR, "enclave-secrets"),
  /** The enclave's sealed pack storage (ciphertext only). */
  enclaveData: join(DEVNET_DIR, "enclave-data"),
  data: join(DEVNET_DIR, "data"),
  logs: join(DEVNET_DIR, "logs"),
} as const;

export const DEFAULT_RPC_URL = "https://api.devnet.solana.com";
export const DEFAULT_API_PORT = 8000;

export const KEY_ENV = { admin: "ADMIN_KEYPAIR", publisher: "PUBLISHER_KEYPAIR", caller: "CALLER_KEYPAIR" } as const;
export type Role = keyof typeof KEY_ENV;

/** Minimum balances to run (lamports) and what we tell people to fund. */
export const MIN_LAMPORTS: Record<Role, bigint> = { admin: 20_000_000n, publisher: 20_000_000n, caller: 5_000_000n };
export const SUGGEST_SOL: Record<Role, string> = { admin: "0.1 SOL (about 3.5 SOL before the program deploy)", publisher: "0.2 SOL", caller: "0.1 SOL" };

export const USAGE = `usage: pnpm devnet:setup [--allow-cluster <genesis>] [--update]
                          [--enclave-url <url> [--trust-roots <pem>] [--expect-rtmr3 <hex>] [--rotate]]
                          [--publisher-mode]
       pnpm devnet:demo  [--allow-cluster <genesis>] [--api-port <port>]
  env:  ADMIN_KEYPAIR, PUBLISHER_KEYPAIR, CALLER_KEYPAIR   paths to Solana CLI key files
        RPC_URL (default ${DEFAULT_RPC_URL}), RPC_URL_FALLBACK (optional)
  setup  preflight (programs deployed, balances), then idempotently: SAS credential
         "inquest" + schema "inquest-asset" v1, gate init_config; writes .devnet/env
  demo   runs pass -> tamper -> proof on the cluster, leaves a live PASS attestation and
         writes .devnet/links.md. Publisher mode: starts the evidence API on 127.0.0.1.
         Enclave mode (after setup --enclave-url): packs, runs and publishes go to the enclave
  --enclave-url    setup: enclave mode 1 with the enclave at <url> (also ENCLAVE_URL): verify its quote,
                   add it to the SAS signers, register_enclave, expected_signer = enclave, set_enclave_policy(1)
  --trust-roots    PEM root(s) to verify the quote against (also ENCLAVE_TRUST_ROOTS; default
                   ENCLAVE_DEV_PKI_DIR/root.cert.pem)
  --expect-rtmr3   pin the code measurement (48-byte hex); otherwise the recorded one is the pin
  --rotate         accept a changed enclave (new key, dev PKI, code_hash or measurement): revoke + re-register
  --publisher-mode setup: switch the gate back to the publisher key (update_config + set_enclave_policy(0))
  --allow-public-simulator-key  rehearsal only: register the public upstream simulator key
  --update         setup: fix a Config / credential that differs (update_config,
                   set_enclave_policy(0), change_authorized_signers) instead of stopping
  --allow-cluster  accept a non-devnet cluster with this genesis hash (local rehearsal only)
  Key paths may also come from .devnet/env (written by setup) for the demo.`;

export class UsageError extends Error {}

export interface DevnetArgs {
  command: "setup" | "demo";
  allowCluster?: string;
  update: boolean;
  apiPort: number;
  rpcUrls: string[];
  /** setup: enclave mode 1 with the enclave at this URL (--enclave-url or ENCLAVE_URL). */
  enclaveUrl?: string;
  trustRoots?: string;
  expectRtmr3?: string;
  rotate: boolean;
  publisherMode: boolean;
  allowPublicKey: boolean;
}

const SETUP_ONLY = ["enclave-url", "trust-roots", "expect-rtmr3", "rotate", "publisher-mode", "allow-public-simulator-key"] as const;
const NEEDS_ENCLAVE = ["trust-roots", "expect-rtmr3", "rotate", "allow-public-simulator-key"] as const;

export function parseDevnetArgs(argv: readonly string[], env: Record<string, string | undefined> = {}): DevnetArgs | { help: true } {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv.filter((a) => a !== "--"),
      strict: true,
      allowPositionals: true,
      options: {
        "allow-cluster": { type: "string" },
        "api-port": { type: "string" },
        update: { type: "boolean" },
        "enclave-url": { type: "string" },
        "trust-roots": { type: "string" },
        "expect-rtmr3": { type: "string" },
        rotate: { type: "boolean" },
        "publisher-mode": { type: "boolean" },
        "allow-public-simulator-key": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const { values, positionals } = parsed;
  if (values.help) return { help: true };
  if (positionals.length !== 1 || (positionals[0] !== "setup" && positionals[0] !== "demo")) {
    throw new UsageError(`expected one command, setup or demo; got ${positionals.length ? positionals.join(" ") : "none"}`);
  }
  const command = positionals[0];
  const allow = values["allow-cluster"];
  if (allow !== undefined) {
    if (!GENESIS_RE.test(allow)) throw new UsageError(`--allow-cluster expects a base58 genesis hash, got ${JSON.stringify(allow)}`);
    if (allow === MAINNET_GENESIS) throw new UsageError("--allow-cluster cannot allow mainnet-beta");
  }
  if (values.update && command !== "setup") throw new UsageError("--update only applies to setup");
  for (const f of SETUP_ONLY) if (values[f] !== undefined && command !== "setup") throw new UsageError(`--${f} only applies to setup`);
  const enclaveUrl = command === "setup" ? values["enclave-url"]?.trim() || env.ENCLAVE_URL?.trim() || undefined : undefined;
  if (values["publisher-mode"] && values["enclave-url"]) throw new UsageError("--publisher-mode and --enclave-url are opposites; pick one");
  if (values["publisher-mode"] && enclaveUrl) throw new UsageError("--publisher-mode: ENCLAVE_URL is set in your shell; unset it first");
  if (enclaveUrl) {
    let u: URL;
    try {
      u = new URL(enclaveUrl);
    } catch {
      throw new UsageError(`--enclave-url is not a URL: ${enclaveUrl}`);
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new UsageError(`--enclave-url must be http(s): ${enclaveUrl}`);
  } else {
    for (const f of NEEDS_ENCLAVE) if (values[f] !== undefined) throw new UsageError(`--${f} needs --enclave-url (or ENCLAVE_URL)`);
  }
  const rtmr3 = values["expect-rtmr3"]?.trim().toLowerCase().replace(/^0x/, "");
  if (rtmr3 !== undefined && !/^[0-9a-f]{96}$/.test(rtmr3)) throw new UsageError("--expect-rtmr3 must be 48 bytes of hex");
  const trustRoots = values["trust-roots"]?.trim() || undefined;
  if (values["api-port"] !== undefined && command !== "demo") throw new UsageError("--api-port only applies to demo");
  const portRaw = values["api-port"] ?? String(DEFAULT_API_PORT);
  const apiPort = Number(portRaw);
  if (!/^\d+$/.test(portRaw) || apiPort < 1 || apiPort > 65535) throw new UsageError(`invalid --api-port ${portRaw}`);

  const primary = env.RPC_URL?.trim() || DEFAULT_RPC_URL;
  const fallback = env.RPC_URL_FALLBACK?.trim();
  const rpcUrls = [primary, ...(fallback && fallback !== primary ? [fallback] : [])];
  for (const [i, u] of rpcUrls.entries()) {
    try {
      assertRpcUrl(u, i === 0 ? "RPC_URL" : "RPC_URL_FALLBACK");
    } catch (e) {
      throw new UsageError((e as Error).message);
    }
  }
  return {
    command,
    update: values.update === true,
    apiPort,
    rpcUrls,
    rotate: values.rotate === true,
    publisherMode: values["publisher-mode"] === true,
    allowPublicKey: values["allow-public-simulator-key"] === true,
    ...(allow !== undefined ? { allowCluster: allow } : {}),
    ...(enclaveUrl ? { enclaveUrl } : {}),
    ...(trustRoots ? { trustRoots } : {}),
    ...(rtmr3 ? { expectRtmr3: rtmr3 } : {}),
  };
}

/** The key PATHS for each role: shell env first, then `fallback` (.devnet/env). Throws naming every missing one. */
export function keyPaths(env: Record<string, string | undefined>, fallback: Record<string, string> = {}): Record<Role, string> {
  const out: Partial<Record<Role, string>> = {};
  const missing: string[] = [];
  for (const [role, name] of Object.entries(KEY_ENV) as [Role, string][]) {
    const v = env[name]?.trim() || fallback[name]?.trim();
    if (v) out[role] = v;
    else missing.push(name);
  }
  if (missing.length) {
    throw new UsageError(
      `missing ${missing.join(", ")}: set each to the PATH of a Solana CLI key file, e.g.\n` +
        "  ADMIN_KEYPAIR=~/.config/inquest/admin.json PUBLISHER_KEYPAIR=~/.config/inquest/publisher.json CALLER_KEYPAIR=~/.config/inquest/caller.json",
    );
  }
  return out as Record<Role, string>;
}

/** Why a key file could not be loaded, without ever echoing its contents. */
export function keyLoadReason(e: unknown): string {
  const code = (e as { code?: string }).code;
  if (code === "ENOENT") return "file not found";
  if (code === "EACCES" || code === "EPERM") return "permission denied";
  if (code === "EISDIR") return "is a directory";
  return "not a Solana CLI key file (JSON array of 64 bytes)";
}

export type RoleKeys = Record<Role, KeyPairSigner>;

export async function loadRoleKeys(paths: Record<Role, string>): Promise<RoleKeys> {
  const out: Partial<RoleKeys> = {};
  for (const [role, name] of Object.entries(KEY_ENV) as [Role, string][]) {
    try {
      out[role] = await loadKeypairFromEnv(name, { [name]: paths[role] });
    } catch (e) {
      // Never include the original error (not even as `cause`): JSON.parse errors quote the file's bytes.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(`${name}: cannot load ${expandHome(paths[role])}: ${keyLoadReason(e)}`);
    }
  }
  const k = out as RoleKeys;
  if (k.admin.address === k.publisher.address) throw new UsageError("ADMIN_KEYPAIR and PUBLISHER_KEYPAIR must be different keys");
  if (k.caller.address === k.publisher.address || k.caller.address === k.admin.address) {
    throw new UsageError("CALLER_KEYPAIR must differ from the admin and publisher keys (it plays the integrating app)");
  }
  return k;
}

export function formatSol(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n;
  const frac = (lamports % 1_000_000_000n).toString().padStart(9, "0").slice(0, 4);
  return `${whole}.${frac} SOL`;
}
