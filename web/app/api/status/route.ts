// Chain mode, evidence API reachability, and the current pack per asset.
import { webConfig } from "@/lib/server/config";
import { health } from "@/lib/server/evidence";
import { handle } from "@/lib/server/http";
import { sourceLabel, store } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => {
    const cfg = webConfig();
    const api = await health(cfg).then(
      (h) => ({ ok: true as const, codeHash: h.code_hash }),
      (e: Error) => ({ ok: false as const, message: e.message }),
    );
    const current = Object.fromEntries(
      [...(await store(cfg).list())].flatMap(([a, s]) => (s.latest ? [[a, { packId: s.latest.packId, source: sourceLabel(s.latest.source) }]] : [])),
    );
    return { chain: cfg.chain, api, packs: current };
  });
}
