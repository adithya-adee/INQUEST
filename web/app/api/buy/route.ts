// Buy share: the purchase calls the gate's require_verified for the asset.
import { assetById } from "@/lib/shared/catalog";
import { chain } from "@/lib/server/chain";
import { BadRequest, handle, jsonBody, str } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// One require_verified transaction, confirmed within 45 s (RealChainAdapter).
export const maxDuration = 60;

export async function POST(req: Request) {
  return handle(async () => {
    const assetId = str(await jsonBody(req), "assetId");
    if (!assetById(assetId)) throw new BadRequest(`unknown asset ${assetId}`);
    return chain().checkGate(assetId);
  });
}
