// Publish to Solana (Console only): the chain adapter pulls the report for packId from the evidence
// API itself (never from this request) and reconciles the stamp: a PASS creates or refreshes it, a
// FAIL revokes it.
import { chain } from "@/lib/server/chain";
import { BadRequest, PACK_ID_RE, handle, jsonBody, str } from "@/lib/server/http";
import { webConfig } from "@/lib/server/config";
import { store } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The enclave waits up to 120 s for confirmations (ENCLAVE_PUBLISH_TIMEOUT_MS); Vercel Hobby allows 300 s.
export const maxDuration = 180;

export async function POST(req: Request) {
  return handle(async () => {
    const packId = str(await jsonBody(req), "packId");
    if (!PACK_ID_RE.test(packId)) throw new BadRequest("invalid packId");
    const r = await chain().publish(packId);
    await store(webConfig()).recordPublish(r.assetId, { packId, action: r.action });
    return r;
  });
}
