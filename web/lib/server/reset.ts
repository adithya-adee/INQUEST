// Reset demo: restore the listed state.
//   simulated: clear the simulated chain and the session's packs.
//   chain:     for each asset inspected this session, upload and run its clean pack and
//              publish it (reconcile recreates or refreshes the attestation). Nothing else
//              on chain is touched, and nothing is deleted.
import "server-only";
import type { PublishView } from "@/lib/shared/chain-types";
import { scenarioFor } from "@/lib/shared/catalog";
import type { ChainAdapter } from "./chain/adapter";
import type { CurrentPack } from "./state";

export interface ResetDeps {
  chain: Pick<ChainAdapter, "mode" | "reset" | "publish">;
  packs: Map<string, CurrentPack>;
  /** Upload + run a listed pack; returns what the inspect route would store. */
  inspectListed: (assetId: string, scenario: string, dir: string) => Promise<CurrentPack>;
}

export interface ResetResult {
  mode: PublishView["mode"];
  republished: { assetId: string; action: PublishView["action"] }[];
}

export async function resetDemo(d: ResetDeps): Promise<ResetResult> {
  if (d.chain.mode === "simulated") {
    await d.chain.reset();
    d.packs.clear();
    return { mode: d.chain.mode, republished: [] };
  }
  const republished: ResetResult["republished"] = [];
  for (const assetId of [...d.packs.keys()].sort()) {
    const clean = scenarioFor(assetId, "clean");
    if (!clean) continue;
    const current = await d.inspectListed(assetId, clean.key, clean.dir);
    const pub = await d.chain.publish(current.packId);
    d.packs.set(assetId, current);
    republished.push({ assetId, action: pub.action });
  }
  return { mode: d.chain.mode, republished };
}
