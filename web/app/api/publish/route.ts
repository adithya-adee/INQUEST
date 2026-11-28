// Publish: the chain adapter pulls the report for packId from the evidence API itself
// (never from this request) and reconciles the attestation.
import { chain } from "@/lib/server/chain";
import { BadRequest, PACK_ID_RE, handle, jsonBody, str } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return handle(async () => {
    const packId = str(await jsonBody(req), "packId");
    if (!PACK_ID_RE.test(packId)) throw new BadRequest("invalid packId");
    return chain().publish(packId);
  });
}
