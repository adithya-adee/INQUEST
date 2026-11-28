// Reset demo: restore the listed state. Simulated mode clears the simulated chain.
import { chain } from "@/lib/server/chain";
import { handle } from "@/lib/server/http";
import { packs } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  return handle(async () => {
    await chain().reset();
    packs().clear();
    return { ok: true, mode: chain().mode };
  });
}
