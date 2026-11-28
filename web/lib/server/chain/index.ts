import "server-only";
import { webConfig } from "../config";
import type { ChainAdapter } from "./adapter";
import { SimulatedAdapter } from "./simulated";

// One adapter per server process. Kept on globalThis so dev-mode module reloads
// don't wipe the simulated chain mid-demo.
const g = globalThis as typeof globalThis & { __inquestChain?: ChainAdapter };

export function chain(): ChainAdapter {
  if (g.__inquestChain) return g.__inquestChain;
  const cfg = webConfig();
  if (cfg.chain === "devnet") {
    throw new Error("INQUEST_CHAIN=devnet is not wired yet; use simulated.");
  }
  g.__inquestChain = new SimulatedAdapter(cfg);
  return g.__inquestChain;
}
