// Inspect card: upload the chosen evidence pack to the evidence API and run it.
// JSON { assetId, scenario } uses a fixture pack; multipart passes an uploaded pack through.
import { assetById, scenarioFor } from "@/lib/shared/catalog";
import { webConfig } from "@/lib/server/config";
import { inspectForm, packDirPath, packForm } from "@/lib/server/evidence";
import { BadRequest, handle, jsonBody, str } from "@/lib/server/http";
import { packs } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return handle(async () => {
    const cfg = webConfig();
    let form: FormData;
    let assetId: string;
    let scenario: string;
    let dir: string | null = null;
    if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
      form = await req.formData();
      assetId = String(form.get("assetId") ?? "");
      form.delete("assetId");
      scenario = "upload";
      if (!assetById(assetId)) throw new BadRequest(`unknown asset ${assetId}`);
    } else {
      const body = await jsonBody(req);
      assetId = str(body, "assetId");
      scenario = str(body, "scenario");
      const s = scenarioFor(assetId, scenario);
      if (!s) throw new BadRequest(`unknown pack ${scenario} for ${assetId}`);
      dir = s.dir;
      form = await packForm(packDirPath(cfg, s.dir));
    }
    const result = await inspectForm(cfg, form);
    if (result.report.asset_id !== assetId) {
      throw new BadRequest(`That pack is for ${result.report.asset_id}, not ${assetId}.`);
    }
    const { packSecret, ...forBrowser } = result;
    packs().set(assetId, { packId: result.packId, scenario, dir, packSecret, report: result.report });
    return forBrowser;
  });
}
