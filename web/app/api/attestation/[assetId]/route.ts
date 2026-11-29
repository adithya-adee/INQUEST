// The stamp for an asset as read from the chain on every request (the marketplace badge polls this).
// `attestation` is the stamp a buyer can rely on: it is null unless the account exists at the derived
// PDA, is SAS-owned, has not expired and passed. `onChain` is the raw account view, and `stamp` says why.
import { isValidAssetId } from "@inquest/publisher";
import { chain } from "@/lib/server/chain";
import { explorerQuery, webConfig } from "@/lib/server/config";
import { BadRequest, handle } from "@/lib/server/http";
import { store } from "@/lib/server/state";
import { liveStamp, nowSecs, stampState } from "@/lib/shared/stamp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ assetId: string }> }) {
  return handle(async () => {
    const { assetId } = await params;
    if (!isValidAssetId(assetId)) throw new BadRequest(`invalid asset ID ${assetId}`);
    const adapter = chain();
    const [onChain, recorded] = await Promise.all([adapter.getAttestation(assetId), store(webConfig()).get(assetId).catch(() => null)]);
    const now = nowSecs();
    return {
      mode: adapter.mode,
      network: adapter.network,
      attestation: liveStamp(onChain, now),
      onChain,
      stamp: { state: stampState(onChain, recorded?.published?.action === "revoke", now), checkedAt: now },
      explorer: adapter.mode === "chain" ? explorerQuery() : null,
    };
  });
}
