// The Console's asset view: each asset's stamp on Solana and its latest pack.
import { assetRows } from "@/lib/server/assets";
import { chain } from "@/lib/server/chain";
import { handle } from "@/lib/server/http";
import { webConfig } from "@/lib/server/config";
import { store } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => ({ rows: await assetRows(chain(), await store(webConfig()).list()) }));
}
