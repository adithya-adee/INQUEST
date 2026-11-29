// Reset demo: restore the listed state.
//   simulated: clear the simulated chain, the session's packs and publish log.
//   chain:     for each catalogue asset inspected this session, inspect its clean sample and
//              publish it (reconcile recreates or refreshes the attestation). Nothing else
//              on chain is touched, and nothing is deleted.
import "server-only";
import type { PublishView } from "@/lib/shared/chain-types";
import { assetById } from "@/lib/shared/catalog";
import type { ChainAdapter } from "./chain/adapter";
import type { DemoStore } from "./state";

export interface ResetDeps {
  chain: Pick<ChainAdapter, "mode" | "reset" | "publish">;
  store: Pick<DemoStore, "list" | "clear" | "recordPublish">;
  /** Inspect the asset's clean sample zip, record it as the asset's latest pack; its pack_id. */
  inspectClean: (assetId: string) => Promise<string>;
}

export interface ResetResult {
  mode: PublishView["mode"];
  republished: { assetId: string; action: PublishView["action"] }[];
}

export async function resetDemo(d: ResetDeps): Promise<ResetResult> {
  if (d.chain.mode === "simulated") {
    await d.chain.reset();
    await d.store.clear();
    return { mode: d.chain.mode, republished: [] };
  }
  const republished: ResetResult["republished"] = [];
  const inspected = [...(await d.store.list())].filter(([, s]) => s.latest).map(([id]) => id);
  for (const assetId of inspected.sort()) {
    if (!assetById(assetId)) continue; // uploaded unknown assets have no clean sample
    const packId = await d.inspectClean(assetId);
    const pub = await d.chain.publish(packId);
    await d.store.recordPublish(assetId, { packId, action: pub.action });
    republished.push({ assetId, action: pub.action });
  }
  return { mode: d.chain.mode, republished };
}
