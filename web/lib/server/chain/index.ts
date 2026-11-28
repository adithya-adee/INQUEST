import "server-only";
import type { TransactionSigner } from "@solana/kit";
import { loadKeypairFromEnv } from "@inquest/publisher";
import { devnetSettings, webConfig } from "../config";
import type { ChainAdapter } from "./adapter";
import { DevnetAdapter } from "./devnet";
import { kitRpc } from "./rpc";
import { SimulatedAdapter } from "./simulated";

// One adapter per server process, chosen by CHAIN_MODE. Kept on globalThis so dev-mode
// module reloads don't wipe the simulated chain mid-demo.
const g = globalThis as typeof globalThis & { __inquestChain?: ChainAdapter };

const once = (name: string) => {
  let p: Promise<TransactionSigner> | undefined;
  return () =>
    (p ??= loadKeypairFromEnv(name).catch((e: Error) => {
      p = undefined; // let a fixed path be picked up on the next try
      throw new Error(`${name} could not be loaded (${e.message}). Point it at a Solana keypair file outside the repo; see web/.env.example.`);
    }));
};

export function chain(): ChainAdapter {
  if (g.__inquestChain) return g.__inquestChain;
  const cfg = webConfig();
  if (cfg.chain === "devnet") {
    const settings = devnetSettings();
    g.__inquestChain = new DevnetAdapter(cfg, settings, {
      rpc: kitRpc(settings.rpcUrl),
      publisher: once("PUBLISHER_KEYPAIR"),
      caller: once("CALLER_KEYPAIR"),
    });
  } else {
    g.__inquestChain = new SimulatedAdapter(cfg);
  }
  return g.__inquestChain;
}
