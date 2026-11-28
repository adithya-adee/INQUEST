import "server-only";
import type { TransactionSigner } from "@solana/kit";
import { loadKeypairFromEnv } from "@inquest/publisher";
import { chainSettings, enclaveSettings, serverEnv, webConfig } from "../config";
import type { ChainAdapter } from "./adapter";
import { RealChainAdapter } from "./real";
import { kitRpc } from "./rpc";
import { SimulatedAdapter } from "./simulated";

// One adapter per server process, chosen by CHAIN_MODE (and PUBLISH_MODE in chain mode). Kept on
// globalThis so dev-mode module reloads don't wipe the simulated chain mid-demo. Restart the web
// server after `pnpm local:up` so it picks up the new stack's settings.
const g = globalThis as typeof globalThis & { __inquestChain?: ChainAdapter };

const once = (env: NodeJS.ProcessEnv, name: string) => {
  let p: Promise<TransactionSigner> | undefined;
  return () =>
    (p ??= loadKeypairFromEnv(name, env).catch((e: Error) => {
      p = undefined; // let a fixed path be picked up on the next try
      throw new Error(`${name} could not be loaded (${e.message}). Point it at a Solana keypair file outside the repo; see web/.env.example.`);
    }));
};

export function chain(): ChainAdapter {
  if (g.__inquestChain) return g.__inquestChain;
  const env = serverEnv() as NodeJS.ProcessEnv;
  const cfg = webConfig(env);
  if (cfg.chain === "chain") {
    const settings = chainSettings(env);
    g.__inquestChain = new RealChainAdapter(cfg, settings, {
      rpc: kitRpc(settings.rpcUrl),
      publisher: once(env, "PUBLISHER_KEYPAIR"),
      caller: once(env, "CALLER_KEYPAIR"),
      ...(cfg.publish === "enclave" ? { enclave: enclaveSettings(env) } : {}),
    });
  } else {
    g.__inquestChain = new SimulatedAdapter(cfg);
  }
  return g.__inquestChain;
}
