// Server-only configuration. The API key, keypairs and RPC never reach the browser.
import "server-only";
import { resolve } from "node:path";
import type { ChainMode } from "@/lib/shared/chain-types";

export type { ChainMode };

type Env = Record<string, string | undefined>;

export interface DevnetSettings {
  rpcUrl: string;
  credential: string;
  schema: string;
  /** Optional override; the publisher's GATE_PROGRAM_ID constant otherwise. */
  gate: string | undefined;
}

export interface WebConfig {
  evidenceApiUrl: string;
  apiKey: string;
  chain: ChainMode;
  repoRoot: string;
}

export function webConfig(env: Env = process.env): WebConfig {
  const chain = (env.CHAIN_MODE ?? "simulated").trim();
  if (chain !== "simulated" && chain !== "devnet") {
    throw new Error(`CHAIN_MODE must be "simulated" or "devnet", got "${chain}"`);
  }
  return {
    evidenceApiUrl: (env.EVIDENCE_API_URL ?? "http://localhost:8000").replace(/\/+$/, ""),
    apiKey: env.API_KEY ?? "",
    chain,
    // `next dev` runs from web/, so the repo (and fixtures/) is one level up.
    repoRoot: resolve(env.INQUEST_REPO_ROOT ?? resolve(process.cwd(), "..")),
  };
}

const need = (env: Env, k: string): string => {
  const v = env[k]?.trim();
  if (!v) throw new Error(`CHAIN_MODE=devnet needs ${k} (see web/.env.example).`);
  return v;
};

/** Read only in devnet mode. Keypair paths are read by loadKeypairFromEnv when first used. */
export function devnetSettings(env: Env = process.env): DevnetSettings {
  return {
    rpcUrl: need(env, "RPC_URL"),
    credential: need(env, "SAS_CREDENTIAL"),
    schema: need(env, "SAS_SCHEMA"),
    gate: env.GATE_PROGRAM_ID?.trim() || undefined,
  };
}

/**
 * The Solana Explorer query for the configured RPC: devnet, or a custom cluster URL for a
 * local validator. Never mainnet (the adapter refuses it).
 */
export function explorerQuery(env: Env = process.env): string {
  const rpc = env.RPC_URL?.trim();
  if (!rpc) return "cluster=devnet";
  const host = new URL(rpc).hostname;
  if (host === "localhost" || host === "127.0.0.1") return `cluster=custom&customUrl=${encodeURIComponent(rpc)}`;
  return "cluster=devnet";
}
