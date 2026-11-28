// Enclave HTTP API (shared contract with the local demo stack):
//   GET  /health       -> {ok:true, status:"ok", code_hash}  (superset of the evidence API's)
//   GET  /attestation  -> {pubkey, code_hash, report_data_hex, quote_hex, event_log,
//                          measurement_hex, doc_hash_hex, platform: 5}
//   POST /publish      body {pack_id} -> publisher JSON log line
//                      requires Authorization: Bearer <ENCLAVE_PUBLISH_TOKEN>
// The enclave never accepts a report in the request body: only pack_id.
// /health and /attestation are public; /publish is disabled (503) without a token.
// Any other path goes to `fallback` when given (the evidence API routes, service.ts).
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { PACK_ID_RE } from "@inquest/publisher";
import type { Attestation } from "./identity.js";
import type { PublishFn } from "./publish.js";

export const DEFAULT_PORT = 8787;
export const DEFAULT_MAX_IN_FLIGHT = 8;
export const MIN_TOKEN_LEN = 16;
const MAX_BODY = 4096;

export interface ServerDeps {
  attestation: Attestation;
  publish: PublishFn;
  /** Bearer token for POST /publish; undefined disables /publish (503). */
  publishToken?: string | undefined;
  /** Max publishes running or queued at once; beyond that 429 (default 8). */
  maxInFlight?: number;
  /** Handles every path that is not /health, /attestation or /publish. */
  fallback?: (req: IncomingMessage, res: ServerResponse) => void;
}

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/** Constant-time check of an Authorization header against the token (compares SHA-256 digests). */
export function bearerOk(header: string | undefined, token: string): boolean {
  const m = /^Bearer (\S+)$/.exec(header ?? "");
  return timingSafeEqual(digest(m?.[1] ?? ""), digest(token)) && m !== null;
}

export function publishTokenFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const t = env.ENCLAVE_PUBLISH_TOKEN?.trim();
  if (!t) return undefined;
  if (t.length < MIN_TOKEN_LEN || /\s/.test(t)) {
    throw new Error(`ENCLAVE_PUBLISH_TOKEN must be at least ${MIN_TOKEN_LEN} non-space characters`);
  }
  return t;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const s = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(s) });
  res.end(s);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    const b = c as Buffer;
    n += b.length;
    if (n > MAX_BODY) throw new HttpError(413, "body too large; send {pack_id} only");
    chunks.push(b);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "body must be JSON {pack_id}");
  }
}

/** Accepts exactly {pack_id: string}; anything else (a report, extra fields) is refused. */
export function parsePublishBody(body: unknown): string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "body must be JSON {pack_id}");
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "pack_id") {
    throw new HttpError(400, "the enclave only accepts {pack_id}; reports are pulled from the evidence API, never taken from the request");
  }
  const id = (body as { pack_id: unknown }).pack_id;
  if (typeof id !== "string" || !PACK_ID_RE.test(id)) throw new HttpError(400, "invalid pack_id");
  return id;
}

export function handler(deps: ServerDeps) {
  const maxInFlight = deps.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
  let inFlight = 0;
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      if (path === "/health" && req.method === "GET") {
        return send(res, 200, { ok: true, status: "ok", code_hash: deps.attestation.code_hash });
      }
      if (path === "/attestation" && req.method === "GET") return send(res, 200, deps.attestation);
      if (path === "/publish" && req.method === "POST") {
        if (deps.publishToken === undefined) throw new HttpError(503, "publish disabled: ENCLAVE_PUBLISH_TOKEN not set");
        if (!bearerOk(req.headers.authorization, deps.publishToken)) {
          res.setHeader("www-authenticate", "Bearer");
          throw new HttpError(401, "missing or wrong bearer token");
        }
        if (inFlight >= maxInFlight) {
          res.setHeader("retry-after", "5");
          throw new HttpError(429, `too many publishes in flight (max ${maxInFlight})`);
        }
        inFlight++;
        try {
          const packId = parsePublishBody(await readJson(req));
          const line = await deps.publish(packId);
          console.log(JSON.stringify(line));
          return send(res, line.action === "error" ? 502 : 200, line);
        } finally {
          inFlight--;
        }
      }
      if (["/health", "/attestation", "/publish"].includes(path)) throw new HttpError(405, "method not allowed");
      if (deps.fallback) return deps.fallback(req, res);
      throw new HttpError(404, "not found");
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      return send(res, 500, { error: (e as Error).message });
    }
  };
}

export function createEnclaveServer(deps: ServerDeps): Server {
  const h = handler(deps);
  return createServer((req, res) => void h(req, res));
}

export function portFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ENCLAVE_PORT?.trim();
  if (!raw) return DEFAULT_PORT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`invalid ENCLAVE_PORT ${raw}`);
  return n;
}
