// Download a sample pack zip, so it can be inspected locally, tampered with and uploaded again.
import { webConfig } from "@/lib/server/config";
import { handle } from "@/lib/server/http";
import { readSample } from "@/lib/server/samples";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  let bytes: Buffer;
  try {
    bytes = await readSample(webConfig(), name);
  } catch (e) {
    return handle(async () => {
      throw e;
    });
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/zip",
      "content-length": String(bytes.length),
      // name is one of the listed sample files ([a-z0-9-].zip), safe in the header as is.
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    },
  });
}
