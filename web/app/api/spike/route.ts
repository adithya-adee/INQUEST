import { deriveWith } from "@inquest/publisher";
import { gateErrorName } from "@inquest/cli";

export const runtime = "nodejs";

export async function GET() {
  return Response.json({ deriveWith: typeof deriveWith, gate6000: gateErrorName(6000) });
}
