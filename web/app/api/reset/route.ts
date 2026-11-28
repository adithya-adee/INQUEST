// Reset demo: restore the listed state (see lib/server/reset.ts).
import { chain } from "@/lib/server/chain";
import { webConfig } from "@/lib/server/config";
import { inspectForm, packDirPath, packForm } from "@/lib/server/evidence";
import { handle } from "@/lib/server/http";
import { resetDemo } from "@/lib/server/reset";
import { packs } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  return handle(async () => {
    const cfg = webConfig();
    return resetDemo({
      chain: chain(),
      packs: packs(),
      inspectListed: async (assetId, scenario, dir) => {
        const r = await inspectForm(cfg, await packForm(packDirPath(cfg, dir)));
        if (r.report.asset_id !== assetId) throw new Error(`clean pack ${dir} is for ${r.report.asset_id}, not ${assetId}`);
        return { packId: r.packId, scenario, dir, packSecret: r.packSecret, report: r.report };
      },
    });
  });
}
