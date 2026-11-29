// INQUEST Console intake: one evidence pack zip (multipart field "pack") or a sample
// (JSON { sample }), unzipped here on the server with the limits in lib/server/unzip.ts, then
// uploaded to the evidence API and run. Returns the report; publishing is a separate step.
import { serverEnv, webConfig } from "@/lib/server/config";
import { BadRequest, handle, jsonBody, str } from "@/lib/server/http";
import { inspectZip } from "@/lib/server/intake";
import { readSample } from "@/lib/server/samples";
import { store } from "@/lib/server/state";
import { tooLargeMessage, uploadLimitBytes } from "@/lib/shared/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Upload, run and record on the backend; a cold enclave can take a while (Vercel Hobby allows 60 s).
export const maxDuration = 60;

/** Multipart overhead allowance on top of the zip limit, for the early Content-Length check. */
const FORM_OVERHEAD = 64 * 1024;

export async function POST(req: Request) {
  return handle(async () => {
    const env = serverEnv();
    const cfg = webConfig(env);
    const limit = uploadLimitBytes(env);
    if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
      const declared = Number(req.headers.get("content-length") ?? "0");
      if (declared > limit + FORM_OVERHEAD) throw new BadRequest(tooLargeMessage(declared, limit, true));
      const form = await req.formData().catch(() => {
        throw new BadRequest("The upload didn't arrive whole. Try again.");
      });
      const file = form.get("pack");
      if (!(file instanceof File)) throw new BadRequest("Choose a .zip file with the pack's manifest.json and PDFs.");
      if (file.size > limit) throw new BadRequest(tooLargeMessage(file.size, limit));
      const name = file.name.replace(/[^\w.\- ]/g, "_").slice(0, 120) || "upload.zip";
      return inspectZip(cfg, new Uint8Array(await file.arrayBuffer()), { kind: "upload", name }, store(cfg));
    }
    const sample = str(await jsonBody(req), "sample");
    return inspectZip(cfg, await readSample(cfg, sample), { kind: "sample", file: sample }, store(cfg));
  });
}
