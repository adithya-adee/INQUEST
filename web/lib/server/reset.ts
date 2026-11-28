// Reset demo: restore the listed state.
//   simulated: clear the simulated chain, the session's packs and publish log.
//   chain:     for each catalogue asset inspected this session, inspect its clean sample and
//              publish it (reconcile recreates or refreshes the attestation). Nothing else
//              on chain is touched, and nothing is deleted.
import "server-only";
import type { PublishView } from "@/lib/shared/chain-types";
import { assetById } from "@/lib/shared/catalog";
import type { ChainAdapter } from "./chain/adapter";
import type { CurrentPack, LastPublish } from "./state";

export interface ResetDeps {
  chain: Pick<ChainAdapter, "mode" | "reset" | "publish">;
  packs: Map<string, CurrentPack>;
  publishes: Map<string, LastPublish>;
  /** Inspect the asset's clean sample zip and store it as the asset's latest pack. */
  inspectClean: (assetId: string) => Promise<CurrentPack>;
}

export interface ResetResult {
  mode: PublishView["mode"];
  republished: { assetId: string; action: PublishView["action"] }[];
}

export async function resetDemo(d: ResetDeps): Promise<ResetResult> {
  if (d.chain.mode === "simulated") {
    await d.chain.reset();
    d.packs.clear();
    d.publishes.clear();
    return { mode: d.chain.mode, republished: [] };
  }
  const republished: ResetResult["republished"] = [];
  for (const assetId of [...d.packs.keys()].sort()) {
    if (!assetById(assetId)) continue; // uploaded unknown assets have no clean sample
    const current = await d.inspectClean(assetId);
    const pub = await d.chain.publish(current.packId);
    d.publishes.set(assetId, { packId: current.packId, action: pub.action });
    republished.push({ assetId, action: pub.action });
  }
  return { mode: d.chain.mode, republished };
}
