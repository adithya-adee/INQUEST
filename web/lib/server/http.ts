import "server-only";
import { EvidenceApiError } from "./evidence";

export class BadRequest extends Error {}

export const PACK_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const API_DOWN =
  "The evidence API isn't running. Start it with `pnpm --filter @inquest/evidence-api start`, then try again.";

/** Run a handler and turn failures into `{ error, message }` JSON the UI can show as-is. */
export async function handle(fn: () => Promise<unknown>): Promise<Response> {
  try {
    return Response.json(await fn());
  } catch (e) {
    if (e instanceof BadRequest) return Response.json({ error: "bad_request", message: e.message }, { status: 400 });
    if (e instanceof EvidenceApiError) {
      return Response.json({ error: e.code, message: e.message }, { status: e.status >= 500 ? 502 : e.status });
    }
    const message = e instanceof Error ? e.message : String(e);
    if (/fetch failed|ECONNREFUSED/.test(message)) {
      return Response.json({ error: "api_unreachable", message: API_DOWN }, { status: 502 });
    }
    console.error(e);
    return Response.json({ error: "internal", message }, { status: 500 });
  }
}

export async function jsonBody(req: Request): Promise<Record<string, unknown>> {
  const body = (await req.json().catch(() => null)) as unknown;
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequest("expected a JSON object body");
  return body as Record<string, unknown>;
}

export function str(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  if (typeof v !== "string" || v === "") throw new BadRequest(`"${key}" is required`);
  return v;
}
