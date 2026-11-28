// The stamp for an asset as read from the chain (the marketplace badge polls this).
import { isValidAssetId } from "@inquest/publisher";
import { chain } from "@/lib/server/chain";
import { BadRequest, handle } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ assetId: string }> }) {
  return handle(async () => {
    const { assetId } = await params;
    if (!isValidAssetId(assetId)) throw new BadRequest(`invalid asset ID ${assetId}`);
    return { mode: chain().mode, attestation: await chain().getAttestation(assetId) };
  });
}
