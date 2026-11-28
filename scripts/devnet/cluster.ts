// Cluster guard for the devnet scripts: every RPC endpoint must report devnet's
// genesis hash before anything is signed or sent. Mainnet is refused always;
// any other cluster only with an explicit --allow-cluster <its genesis>
// (used to rehearse against a local solana-test-validator).
import { assertNotMainnet } from "@inquest/publisher";

export const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const TESTNET_GENESIS = "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY";

export const GENESIS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export type Cluster = { kind: "devnet"; genesis: string } | { kind: "custom"; genesis: string };

export class ClusterError extends Error {}

/** Decide whether a cluster identified by `genesis` may be used. Pure. */
export function checkGenesis(genesis: string, allowCluster?: string): Cluster {
  if (genesis === MAINNET_GENESIS) throw new ClusterError("refusing mainnet-beta (genesis " + MAINNET_GENESIS + "): INQUEST runs on devnet and localnet only");
  if (genesis === DEVNET_GENESIS) return { kind: "devnet", genesis };
  if (allowCluster !== undefined && allowCluster === genesis) return { kind: "custom", genesis };
  const name = genesis === TESTNET_GENESIS ? "testnet" : "an unknown cluster";
  throw new ClusterError(
    `RPC is on ${name} (genesis ${genesis}), not devnet (${DEVNET_GENESIS}). ` +
      "Point RPC_URL at devnet, or pass --allow-cluster <genesis> to use this cluster on purpose (local testing only).",
  );
}

/** Validate an RPC URL before it is used at all (scheme + no mainnet hostname). */
export function assertRpcUrl(url: string, name = "RPC_URL"): void {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ClusterError(`${name} is not a URL: ${JSON.stringify(url)}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new ClusterError(`${name} must be http(s): ${url}`);
  try {
    assertNotMainnet(url);
  } catch (e) {
    throw new ClusterError((e as Error).message);
  }
}

/** Explorer query string for a cluster: devnet, or a custom RPC (local rehearsal). */
export function explorerCluster(cluster: Cluster, rpcUrl: string): string {
  return cluster.kind === "devnet" ? "cluster=devnet" : `cluster=custom&customUrl=${encodeURIComponent(rpcUrl)}`;
}
