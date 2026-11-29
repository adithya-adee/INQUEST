// The Console's "Assets on Solana": every catalogue asset, plus any other asset ID inspected this
// session, with its stamp as read from the chain and its latest pack.
import "server-only";
import { ASSETS, assetById } from "@/lib/shared/catalog";
import type { AssetRow } from "@/lib/shared/chain-types";
import { nowSecs, stampState } from "@/lib/shared/stamp";
import type { ChainAdapter } from "./chain/adapter";
import { sourceLabel, type AssetState } from "./state";

export async function assetRows(
  chain: Pick<ChainAdapter, "getAttestation">,
  recorded: Map<string, AssetState>,
): Promise<AssetRow[]> {
  const ids = [...ASSETS.map((a) => a.id), ...[...recorded].filter(([id, s]) => s.latest && !assetById(id)).map(([id]) => id).sort()];
  return Promise.all(
    ids.map(async (assetId): Promise<AssetRow> => {
      const att = await chain.getAttestation(assetId).catch(() => null);
      const pack = recorded.get(assetId)?.latest;
      const last = recorded.get(assetId)?.published;
      const stamp: AssetRow["stamp"] = att
        ? { kind: stampState(att, false, nowSecs()) === "verified" ? "verified" : "other", tier: att.tier, expiry: att.expiry, address: att.address }
        : last?.action === "revoke"
          ? { kind: "revoked" }
          : { kind: "none" };
      return {
        assetId,
        name: assetById(assetId)?.name ?? null,
        stamp,
        latest: pack ? { source: sourceLabel(pack.source), overall: pack.overall } : null,
      };
    }),
  );
}
