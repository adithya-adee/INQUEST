import { assetById } from "@/lib/shared/catalog";
import { chain } from "@/lib/server/chain";
import { BadRequest, handle } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ assetId: string }> }) {
  return handle(async () => {
    const { assetId } = await params;
    if (!assetById(assetId)) throw new BadRequest(`unknown asset ${assetId}`);
    return { mode: chain().mode, attestation: await chain().getAttestation(assetId) };
  });
}
