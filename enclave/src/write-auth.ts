// Optional API key on the pack-changing routes (POST /packs, POST /packs/{id}/run).
// The evidence API leaves them open (a local demo convenience); on a public host (Render,
// docs/render.md) ENCLAVE_WRITE_REQUIRES_API_KEY=1 puts them behind the same API key as
// /report and /proof. Dependency-free so the Render supervisor can import it cheaply.
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/** Same header rules as the evidence API: `x-api-key: <key>` or `Authorization: Bearer <key>`. Constant time. */
export function apiKeyOk(req: Pick<IncomingMessage, "headers">, apiKey: string): boolean {
  const x = req.headers["x-api-key"];
  const auth = req.headers.authorization;
  const given = (typeof x === "string" ? x : undefined) ?? (auth?.startsWith("Bearer ") ? auth.slice(7) : undefined);
  return given !== undefined && timingSafeEqual(digest(given), digest(apiKey));
}

/** True for requests that change pack state: anything but GET/HEAD under /packs. */
export function isPackWrite(req: Pick<IncomingMessage, "method" | "url">): boolean {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  return /^\/packs(\/|$)/.test(path) && req.method !== "GET" && req.method !== "HEAD";
}

/** ENCLAVE_WRITE_REQUIRES_API_KEY: "1"/"true" on, "0"/"false"/unset off; anything else is an error. */
export function writeAuthFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.ENCLAVE_WRITE_REQUIRES_API_KEY?.trim().toLowerCase();
  if (!v || v === "0" || v === "false") return false;
  if (v === "1" || v === "true") return true;
  throw new Error(`ENCLAVE_WRITE_REQUIRES_API_KEY must be 1 or 0, got ${JSON.stringify(v)}`);
}
