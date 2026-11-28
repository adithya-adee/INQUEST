// Chain mode, evidence API reachability, and the current pack per asset.
import { webConfig } from "@/lib/server/config";
import { health } from "@/lib/server/evidence";
import { handle } from "@/lib/server/http";
import { packs, sourceLabel } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => {
    const cfg = webConfig();
    const api = await health(cfg).then(
      (h) => ({ ok: true as const, codeHash: h.code_hash }),
      (e: Error) => ({ ok: false as const, message: e.message }),
    );
    const current = Object.fromEntries([...packs()].map(([a, p]) => [a, { packId: p.packId, source: sourceLabel(p.source) }]));
    return { chain: cfg.chain, api, packs: current };
  });
}
