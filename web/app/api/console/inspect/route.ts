// INQUEST Console intake: one evidence pack zip (multipart field "pack") or a sample
// (JSON { sample }), unzipped here on the server with the limits in lib/server/unzip.ts, then
// uploaded to the evidence API and run. Returns the report; publishing is a separate step.
import { webConfig } from "@/lib/server/config";
import { BadRequest, handle, jsonBody, str } from "@/lib/server/http";
import { inspectZip } from "@/lib/server/intake";
import { readSample } from "@/lib/server/samples";
import { packs } from "@/lib/server/state";
import { ZIP_LIMITS, mb } from "@/lib/server/unzip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Multipart overhead allowance on top of the zip limit, for the early Content-Length check. */
const FORM_OVERHEAD = 64 * 1024;

export async function POST(req: Request) {
  return handle(async () => {
    const cfg = webConfig();
    if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
      const declared = Number(req.headers.get("content-length") ?? "0");
      if (declared > ZIP_LIMITS.maxZipBytes + FORM_OVERHEAD) {
        throw new BadRequest(`That zip is about ${mb(declared)}. Packs can be up to ${mb(ZIP_LIMITS.maxZipBytes)}.`);
      }
      const form = await req.formData().catch(() => {
        throw new BadRequest("The upload didn't arrive whole. Try again.");
      });
      const file = form.get("pack");
      if (!(file instanceof File)) throw new BadRequest("Choose a .zip file with the pack's manifest.json and PDFs.");
      if (file.size > ZIP_LIMITS.maxZipBytes) {
        throw new BadRequest(`That zip is ${mb(file.size)}. Packs can be up to ${mb(ZIP_LIMITS.maxZipBytes)}.`);
      }
      const name = file.name.replace(/[^\w.\- ]/g, "_").slice(0, 120) || "upload.zip";
      return inspectZip(cfg, new Uint8Array(await file.arrayBuffer()), { kind: "upload", name }, packs());
    }
    const sample = str(await jsonBody(req), "sample");
    return inspectZip(cfg, await readSample(cfg, sample), { kind: "sample", file: sample }, packs());
  });
}
