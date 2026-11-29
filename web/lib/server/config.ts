// Server-only configuration. The API key, keypairs, RPC and enclave token never reach the browser.
import "server-only";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ChainMode, Network } from "@/lib/shared/chain-types";

export type { ChainMode, Network };

type Env = Record<string, string | undefined>;

/** Where publish happens in chain mode: this server with PUBLISHER_KEYPAIR, or the enclave's /publish. */
export type PublishMode = "direct" | "enclave";

/** A real Solana cluster. Mainnet is never accepted. */
export type Cluster = Exclude<Network, "simulated">;

export interface ChainSettings {
  rpcUrl: string;
  /** localnet when RPC_URL is this machine (pnpm local:up), devnet otherwise. */
  cluster: Cluster;
  credential: string;
  schema: string;
  /** Optional override; the publisher's GATE_PROGRAM_ID constant otherwise. */
  gate: string | undefined;
  /**
   * The signer's EnclaveRecord (ENCLAVE_RECORD, written by pnpm local:up with ENCLAVE_URL). When the
   * gate runs enclave policy 1, require_verified needs it as remaining_accounts[0].
   */
  enclaveRecord: string | undefined;
}

export interface EnclaveSettings {
  url: string;
  token: string;
}

/** Where the latest pack per asset and the last publish live (lib/server/state.ts). */
export type StateStore = "memory" | "backend";

export interface WebConfig {
  evidenceApiUrl: string;
  apiKey: string;
  chain: ChainMode;
  publish: PublishMode;
  state: StateStore;
  repoRoot: string;
}

// --- env ---------------------------------------------------------------------------------

/** KEY=value lines as pnpm local:up writes them (bare, or single-quoted); # comments. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!m) throw new Error(`line ${i + 1}: expected KEY=value`);
    const v = m[2]!;
    out[m[1]!] = v.length >= 2 && v.startsWith("'") && v.endsWith("'") ? v.slice(1, -1) : v;
  }
  return out;
}

/**
 * The server's environment. With INQUEST_ENV_FILE (e.g. ../.localnet/env from pnpm local:up), that
 * file's values override the process env: local:up regenerates the API key, SAS addresses and
 * enclave token on every run, so the file is the source of truth for the stack it describes.
 * Relative paths resolve from the web/ directory (where next runs).
 */
export function serverEnv(base: Env = process.env, read: (p: string) => string = (p) => readFileSync(p, "utf8")): Env {
  const file = base.INQUEST_ENV_FILE?.trim();
  if (!file) return base;
  const path = resolve(process.cwd(), file);
  let text: string;
  try {
    text = read(path);
  } catch {
    throw new Error(`INQUEST_ENV_FILE=${file}: cannot read ${path}. Run \`pnpm local:up\` first, or unset it.`);
  }
  let vars: Record<string, string>;
  try {
    vars = parseEnvFile(text);
  } catch (e) {
    throw new Error(`INQUEST_ENV_FILE=${file}: ${(e as Error).message}`);
  }
  return { ...base, ...vars };
}

// --- modes -------------------------------------------------------------------------------

export function webConfig(env: Env = serverEnv()): WebConfig {
  const chain = (env.CHAIN_MODE ?? "simulated").trim();
  if (chain === "devnet") {
    throw new Error("CHAIN_MODE=devnet was renamed to CHAIN_MODE=chain; RPC_URL picks localnet or devnet.");
  }
  if (chain !== "simulated" && chain !== "chain") {
    throw new Error(`CHAIN_MODE must be "simulated" or "chain", got "${chain}"`);
  }
  const publish = (env.PUBLISH_MODE ?? "direct").trim();
  if (publish !== "direct" && publish !== "enclave") {
    throw new Error(`PUBLISH_MODE must be "direct" or "enclave", got "${publish}"`);
  }
  if (publish === "enclave" && chain !== "chain") {
    throw new Error("PUBLISH_MODE=enclave needs CHAIN_MODE=chain: the enclave publishes to a real cluster.");
  }
  const evidenceApiUrl = (env.EVIDENCE_API_URL?.trim() || "http://localhost:8000").replace(/\/+$/, "");
  return {
    evidenceApiUrl,
    apiKey: env.API_KEY?.trim() ?? "",
    chain,
    publish,
    state: stateStore(env, publish, evidenceApiUrl),
    // `next dev` runs from web/, so the repo (and fixtures/) is one level up.
    repoRoot: resolve(env.INQUEST_REPO_ROOT ?? resolve(process.cwd(), "..")),
  };
}

/**
 * STATE_STORE: memory or backend. Unset: backend when the enclave publishes and is also the evidence
 * API (EVIDENCE_API_URL = ENCLAVE_URL), since only the enclave keeps the asset index; memory otherwise.
 */
function stateStore(env: Env, publish: PublishMode, evidenceApiUrl: string): StateStore {
  const raw = env.STATE_STORE?.trim();
  const enclaveUrl = env.ENCLAVE_URL?.trim().replace(/\/+$/, "");
  if (!raw) return publish === "enclave" && enclaveUrl === evidenceApiUrl ? "backend" : "memory";
  if (raw !== "memory" && raw !== "backend") throw new Error(`STATE_STORE must be "memory" or "backend", got "${raw}"`);
  if (raw === "backend" && publish !== "enclave") {
    throw new Error("STATE_STORE=backend needs PUBLISH_MODE=enclave: the enclave keeps the asset index and records its publishes.");
  }
  return raw;
}

const need = (env: Env, k: string, mode: string): string => {
  const v = env[k]?.trim();
  if (!v) throw new Error(`${mode} needs ${k} (see web/.env.example).`);
  return v;
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]);

/** localnet for an RPC on this machine, devnet otherwise. */
export function clusterOf(rpcUrl: string): Cluster {
  let host: string;
  try {
    host = new URL(rpcUrl).hostname;
  } catch {
    throw new Error("RPC_URL is not a valid URL. Check it in the env file.");
  }
  return LOCAL_HOSTS.has(host) ? "localnet" : "devnet";
}

/** Read only in chain mode. Keypair paths are read by loadKeypairFromEnv when first used. */
export function chainSettings(env: Env = serverEnv()): ChainSettings {
  const rpcUrl = need(env, "RPC_URL", "CHAIN_MODE=chain");
  return {
    rpcUrl,
    cluster: clusterOf(rpcUrl),
    credential: need(env, "SAS_CREDENTIAL", "CHAIN_MODE=chain"),
    schema: need(env, "SAS_SCHEMA", "CHAIN_MODE=chain"),
    gate: env.GATE_PROGRAM_ID?.trim() || undefined,
    enclaveRecord: env.ENCLAVE_RECORD?.trim() || undefined,
  };
}

/** Read only with PUBLISH_MODE=enclave. */
export function enclaveSettings(env: Env = serverEnv()): EnclaveSettings {
  const url = need(env, "ENCLAVE_URL", "PUBLISH_MODE=enclave").replace(/\/+$/, "");
  try {
    new URL(url);
  } catch {
    throw new Error(`ENCLAVE_URL is not a valid URL: ${url}`);
  }
  return { url, token: need(env, "ENCLAVE_PUBLISH_TOKEN", "PUBLISH_MODE=enclave") };
}

/**
 * The Solana Explorer query for the configured RPC: devnet, or a custom cluster URL for a
 * local validator. Never mainnet (the adapter refuses it).
 */
export function explorerQuery(env: Env = serverEnv()): string {
  const rpc = env.RPC_URL?.trim();
  if (!rpc) return "cluster=devnet";
  return clusterOf(rpc) === "localnet" ? `cluster=custom&customUrl=${encodeURIComponent(rpc)}` : "cluster=devnet";
}
