// Proxies GET /packs/:id/proof/:record with the server's API key. The browser verifies
// the returned path itself.
import { webConfig } from "@/lib/server/config";
import { fetchProof } from "@/lib/server/evidence";
import { BadRequest, PACK_ID_RE, handle } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RECORD_RE = /^[A-Za-z0-9:_.-]{1,128}$/;

export async function GET(_req: Request, { params }: { params: Promise<{ packId: string; recordId: string }> }) {
  return handle(async () => {
    const { packId, recordId } = await params;
    if (!PACK_ID_RE.test(packId) || !RECORD_RE.test(recordId)) throw new BadRequest("invalid pack or record id");
    return fetchProof(webConfig(), packId, recordId);
  });
}
