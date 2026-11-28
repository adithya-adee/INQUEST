// Pluggable attestation signer for the local demo.
//   default        local publisher key: runs the real `inquest-publish` bin
//   ENCLAVE_URL    the enclave service signs and sends instead:
//                    POST {ENCLAVE_URL}/publish {pack_id} -> the publisher JSON log line
//                    GET  {ENCLAVE_URL}/attestation        -> {pubkey, measurement_hex, doc_hash_hex, platform, ...}
import { spawn } from "node:child_process";
import { join } from "node:path";
import { address, type Address } from "@solana/kit";
import { PACK_ID_RE, fromHex } from "@inquest/publisher";
import { REPO_ROOT } from "./paths.js";

export const PUBLISH_ACTIONS = ["create", "refresh", "revoke", "noop", "unchanged"] as const;
export type PublishAction = (typeof PUBLISH_ACTIONS)[number];

export interface PublishLog {
  pack_id: string;
  asset_id: string;
  attestation: string;
  action: PublishAction;
  signatures: string[];
}

/** Parse and validate one publisher JSON log line (object or text). Throws on `action: "error"`. */
export function parsePublishLog(input: unknown): PublishLog {
  let v: unknown = input;
  if (typeof v === "string") {
    const line = v.trim().split("\n").filter(Boolean).at(-1) ?? "";
    try {
      v = JSON.parse(line);
    } catch {
      throw new Error(`publisher output is not a JSON log line: ${JSON.stringify(line.slice(0, 200))}`);
    }
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("publisher log is not a JSON object");
  const o = v as Record<string, unknown>;
  if (o.action === "error") throw new Error(`publisher error: ${String(o.error ?? "unknown")}`);
  if (typeof o.action !== "string" || !(PUBLISH_ACTIONS as readonly string[]).includes(o.action)) {
    throw new Error(`publisher log has unknown action ${JSON.stringify(o.action)}`);
  }
  for (const k of ["pack_id", "asset_id", "attestation"] as const) {
    if (typeof o[k] !== "string") throw new Error(`publisher log is missing ${k}`);
  }
  if (!Array.isArray(o.signatures) || !o.signatures.every((s) => typeof s === "string")) {
    throw new Error("publisher log signatures must be an array of strings");
  }
  return {
    pack_id: o.pack_id as string,
    asset_id: o.asset_id as string,
    attestation: o.attestation as string,
    action: o.action as PublishAction,
    signatures: o.signatures as string[],
  };
}

export interface Signer {
  readonly kind: "local" | "enclave";
  publish(packId: string): Promise<PublishLog>;
}

/** Runs `publisher/bin/inquest-publish.mjs --pack <id>` with the local stack env. */
export class LocalPublisherSigner implements Signer {
  readonly kind = "local";
  constructor(private readonly env: Record<string, string>) {}

  publish(packId: string): Promise<PublishLog> {
    if (!PACK_ID_RE.test(packId)) return Promise.reject(new Error(`invalid pack id ${packId}`));
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [join(REPO_ROOT, "publisher/bin/inquest-publish.mjs"), "--pack", packId], {
        cwd: REPO_ROOT,
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...this.env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.stderr.on("data", (d: Buffer) => (err += d.toString()));
      child.on("error", reject);
      child.on("close", (code) => {
        try {
          const log = parsePublishLog(out);
          if (code !== 0) throw new Error(`inquest-publish exited ${code}`);
          resolve(log);
        } catch (e) {
          reject(new Error(`${(e as Error).message}${err ? `\n${err.trim()}` : ""}`));
        }
      });
    });
  }
}

export function enclaveUrl(base: string, path: string): string {
  const u = new URL(base);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`unsupported ENCLAVE_URL ${base}`);
  if (u.search || u.hash) throw new Error(`ENCLAVE_URL must not have a query or fragment: ${base}`);
  // Keep any base path (e.g. a gateway prefix): join relative to a trailing-slash base.
  if (!u.pathname.endsWith("/")) u.pathname += "/";
  return new URL(path.replace(/^\/+/, ""), u).toString();
}

export class EnclaveSigner implements Signer {
  readonly kind = "enclave";
  constructor(
    private readonly baseUrl: string,
    private readonly doFetch: typeof globalThis.fetch = globalThis.fetch,
    /** ENCLAVE_PUBLISH_TOKEN: the enclave's /publish requires `Authorization: Bearer <token>`. */
    private readonly token?: string,
  ) {}

  async publish(packId: string): Promise<PublishLog> {
    if (!PACK_ID_RE.test(packId)) throw new Error(`invalid pack id ${packId}`);
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const res = await reach(this.baseUrl, () => this.doFetch(enclaveUrl(this.baseUrl, "/publish"), {
      method: "POST",
      headers,
      body: JSON.stringify({ pack_id: packId }),
      redirect: "error",
    }));
    const text = await res.text();
    if (!res.ok) {
      // 502 carries the publisher error log line {pack_id, action: "error", signatures: [], error}
      let detail = text.slice(0, 300);
      try {
        parsePublishLog(text);
      } catch (e) {
        detail = (e as Error).message;
      }
      throw new Error(`enclave /publish returned ${res.status}: ${detail}`);
    }
    return parsePublishLog(text);
  }
}

export function selectSigner(env: Record<string, string | undefined>, localEnv: Record<string, string>): Signer {
  const url = env.ENCLAVE_URL?.trim();
  const token = env.ENCLAVE_PUBLISH_TOKEN?.trim() || localEnv.ENCLAVE_PUBLISH_TOKEN;
  return url ? new EnclaveSigner(url, globalThis.fetch, token) : new LocalPublisherSigner(localEnv);
}

// --- enclave attestation (for local-up) --------------------------------------

/** EnclaveRecord.platform tags (contract §15; SCC enclave_type values). */
export const PLATFORMS: Readonly<Record<string, number>> = {
  "amd-sev-snp": 1,
  "sev-snp": 1,
  snp: 1,
  "aws-nitro": 2,
  nitro: 2,
  gcp: 3,
  "gcp-confidential-space": 3,
  "intel-tdx": 5,
  tdx: 5,
};
const PLATFORM_CODES = new Set([1, 2, 3, 5]);

export function platformCode(p: unknown): number {
  if (typeof p === "number" && PLATFORM_CODES.has(p)) return p;
  if (typeof p === "string") {
    const n = PLATFORMS[p.trim().toLowerCase().replace(/_/g, "-")];
    if (n !== undefined) return n;
    if (/^\d+$/.test(p) && PLATFORM_CODES.has(Number(p))) return Number(p);
  }
  throw new Error(`unsupported enclave platform ${JSON.stringify(p)} (expected 1|2|3|5 or ${Object.keys(PLATFORMS).join("|")})`);
}

export interface EnclaveAttestation {
  pubkey: Address;
  platform: number;
  measurement: Uint8Array; // 48 bytes
  docHash: Uint8Array; // 32 bytes
  /** From the service if it states one; otherwise local-up picks a default. */
  expiresAt?: bigint;
}

export function parseEnclaveAttestation(input: unknown): EnclaveAttestation {
  if (typeof input !== "object" || input === null) throw new Error("enclave /attestation is not a JSON object");
  const o = input as Record<string, unknown>;
  if (typeof o.pubkey !== "string") throw new Error("enclave attestation is missing pubkey");
  const hexField = (k: string, bytes: number): Uint8Array => {
    const v = o[k];
    if (typeof v !== "string" || !new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(v.toLowerCase())) {
      throw new Error(`enclave attestation ${k} must be ${bytes * 2} hex chars`);
    }
    return fromHex(v.toLowerCase());
  };
  const measurement = hexField("measurement_hex", 48);
  if (measurement.every((b) => b === 0)) throw new Error("enclave measurement is all zero");
  const out: EnclaveAttestation = {
    pubkey: address(o.pubkey),
    platform: platformCode(o.platform),
    measurement,
    docHash: hexField("doc_hash_hex", 32),
  };
  if (o.expires_at !== undefined) {
    if (typeof o.expires_at !== "number" || !Number.isSafeInteger(o.expires_at)) throw new Error("enclave expires_at must be integer unix seconds");
    out.expiresAt = BigInt(o.expires_at);
  }
  return out;
}

export async function fetchEnclaveAttestation(
  baseUrl: string,
  doFetch: typeof globalThis.fetch = globalThis.fetch,
): Promise<EnclaveAttestation> {
  const res = await reach(baseUrl, () => doFetch(enclaveUrl(baseUrl, "/attestation"), { headers: { accept: "application/json" }, redirect: "error" }));
  if (!res.ok) throw new Error(`enclave /attestation returned ${res.status}`);
  return parseEnclaveAttestation(await res.json());
}

/** GET {ENCLAVE_URL}/health -> 200 {"ok": true}. */
export async function enclaveHealthy(baseUrl: string, doFetch: typeof globalThis.fetch = globalThis.fetch): Promise<boolean> {
  try {
    const res = await doFetch(enclaveUrl(baseUrl, "/health"), { redirect: "error", signal: AbortSignal.timeout(3_000) });
    return res.ok && ((await res.json()) as { ok?: unknown }).ok === true;
  } catch {
    return false;
  }
}

/** Turn a bare "fetch failed" into an actionable message. */
async function reach(baseUrl: string, call: () => Promise<Response>): Promise<Response> {
  try {
    return await call();
  } catch (e) {
    throw new Error(`enclave service unreachable at ${baseUrl}: ${(e as Error).message}`, { cause: e });
  }
}
