// Publish to Solana (Console only): the chain adapter pulls the report for packId from the evidence
// API itself (never from this request) and reconciles the stamp: a PASS creates or refreshes it, a
// FAIL revokes it.
import { chain } from "@/lib/server/chain";
import { BadRequest, PACK_ID_RE, handle, jsonBody, str } from "@/lib/server/http";
import { publishes } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return handle(async () => {
    const packId = str(await jsonBody(req), "packId");
    if (!PACK_ID_RE.test(packId)) throw new BadRequest("invalid packId");
    const r = await chain().publish(packId);
    publishes().set(r.assetId, { packId, action: r.action });
    return r;
  });
}
