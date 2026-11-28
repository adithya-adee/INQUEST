// Reset demo: restore the listed state (see lib/server/reset.ts).
import { assetById, sampleFile } from "@/lib/shared/catalog";
import { chain } from "@/lib/server/chain";
import { webConfig } from "@/lib/server/config";
import { handle } from "@/lib/server/http";
import { inspectZip } from "@/lib/server/intake";
import { resetDemo } from "@/lib/server/reset";
import { readSample } from "@/lib/server/samples";
import { packs, publishes } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  return handle(async () => {
    const cfg = webConfig();
    return resetDemo({
      chain: chain(),
      packs: packs(),
      publishes: publishes(),
      inspectClean: async (assetId) => {
        const file = sampleFile(assetById(assetId)!);
        const r = await inspectZip(cfg, await readSample(cfg, file), { kind: "sample", file }, packs());
        if (r.assetId !== assetId) throw new Error(`clean sample ${file} is for ${r.assetId}, not ${assetId}`);
        return packs().get(assetId)!;
      },
    });
  });
}
