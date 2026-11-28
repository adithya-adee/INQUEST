// The Console's "Assets on Solana": every catalogue asset, plus any other asset ID inspected this
// session, with its stamp as read from the chain and its latest pack.
import "server-only";
import type { Overall } from "@inquest/core";
import { ASSETS, assetById } from "@/lib/shared/catalog";
import type { AssetRow } from "@/lib/shared/chain-types";
import { nowSecs, stampState } from "@/lib/shared/stamp";
import type { ChainAdapter } from "./chain/adapter";
import { sourceLabel, type CurrentPack, type LastPublish } from "./state";

export async function assetRows(
  chain: Pick<ChainAdapter, "getAttestation">,
  packs: Map<string, CurrentPack>,
  publishes: Map<string, LastPublish>,
): Promise<AssetRow[]> {
  const ids = [...ASSETS.map((a) => a.id), ...[...packs.keys()].filter((id) => !assetById(id)).sort()];
  return Promise.all(
    ids.map(async (assetId): Promise<AssetRow> => {
      const att = await chain.getAttestation(assetId).catch(() => null);
      const pack = packs.get(assetId);
      const last = publishes.get(assetId);
      const stamp: AssetRow["stamp"] = att
        ? { kind: stampState(att, false, nowSecs()) === "verified" ? "verified" : "other", tier: att.tier, expiry: att.expiry, address: att.address }
        : last?.action === "revoke"
          ? { kind: "revoked" }
          : { kind: "none" };
      return {
        assetId,
        name: assetById(assetId)?.name ?? null,
        stamp,
        latest: pack ? { source: sourceLabel(pack.source), overall: pack.report.overall as Overall } : null,
      };
    }),
  );
}
