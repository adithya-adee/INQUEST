// Server-only configuration. The API key, keypairs and RPC never reach the browser.
import "server-only";
import { resolve } from "node:path";

export type ChainMode = "simulated" | "devnet";

export interface WebConfig {
  evidenceApiUrl: string;
  apiKey: string;
  chain: ChainMode;
  repoRoot: string;
}

export function webConfig(env: NodeJS.ProcessEnv = process.env): WebConfig {
  const chain = (env.INQUEST_CHAIN ?? "simulated").trim();
  if (chain !== "simulated" && chain !== "devnet") {
    throw new Error(`INQUEST_CHAIN must be "simulated" or "devnet", got "${chain}"`);
  }
  return {
    evidenceApiUrl: (env.EVIDENCE_API_URL ?? "http://localhost:8000").replace(/\/+$/, ""),
    apiKey: env.API_KEY ?? "",
    chain,
    // `next dev` runs from web/, so the repo (and fixtures/) is one level up.
    repoRoot: resolve(env.INQUEST_REPO_ROOT ?? resolve(process.cwd(), "..")),
  };
}
