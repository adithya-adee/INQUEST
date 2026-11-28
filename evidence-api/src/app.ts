// Evidence API (plan §3.2).
//   POST /packs                         none     upload manifest + PDFs (multipart) -> pack_id, pack_secret (once)
//   POST /packs/:id/run                 none     extract, check, NAV, Merkle -> report (idempotent)
//   GET  /packs/:id/report              API key  stored report (the publisher's only input)
//   GET  /packs/:id/proof/:record_id    API key  record, salt and sibling path to evidence_root
//   GET  /health                        none     liveness
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from "fastify";
import multipart from "@fastify/multipart";
import { timingSafeEqual } from "node:crypto";
import { hex, proofFor, sha256, type Report } from "@inquest/core";
import type { Config } from "./config.js";
import { ManifestError, ingest, parseManifest } from "./ingest.js";
import { runPipeline, type RunResult } from "./pipeline.js";
import { newPackSecret } from "./secrets.js";
import { PACK_ID_RE, diskBackend, newPackId, type PackBackend } from "./store.js";

export type AppConfig = Pick<Config, "apiKey" | "packSecretKey" | "codeHash" | "dataDir" | "maxFileBytes">;
/** Everything buildPackApp needs besides storage. */
export type PackAppConfig = Pick<Config, "apiKey" | "codeHash" | "maxFileBytes">;

const MAX_FILES = 32;
const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

class HttpError extends Error {
  constructor(readonly statusCode: number, readonly error: string, message: string) {
    super(message);
  }
}
const notFound = (msg: string) => new HttpError(404, "not_found", msg);
const unprocessable = (msg: string) => new HttpError(422, "invalid_manifest", msg);

const digest = (s: string) => sha256(Buffer.from(s, "utf8"));

/** Re-derive everything from a stored pack. Deterministic: same pack + secret + code => same bytes. */
export async function runStoredPack(store: PackBackend, id: string, codeHash: string): Promise<RunResult> {
  const stored = await store.manifest(id);
  if (!stored) throw notFound(`unknown pack ${id}`);
  const manifest = parseManifest(stored);
  const secret = await store.secret(id);
  const pack = await ingest(manifest, (name) => store.file(id, name));
  return runPipeline(pack, { packId: id, packSecret: secret, codeHash });
}

export async function buildApp(cfg: AppConfig, opts: FastifyServerOptions = {}): Promise<FastifyInstance> {
  return buildPackApp(cfg, diskBackend(cfg.dataDir, cfg.packSecretKey), opts);
}

/** The API over any PackBackend (the enclave passes sealed storage). */
export async function buildPackApp(cfg: PackAppConfig, store: PackBackend, opts: FastifyServerOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ...opts });
  const apiKeyDigest = digest(cfg.apiKey);

  await app.register(multipart, {
    limits: { fileSize: cfg.maxFileBytes, files: MAX_FILES, fields: 4, fieldSize: 256 * 1024 },
  });

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.error, message: err.message });
    if (err instanceof ManifestError) return reply.code(422).send({ error: "invalid_manifest", message: err.message });
    if (err.statusCode === 413 || err.code === "FST_REQ_FILE_TOO_LARGE") {
      return reply.code(413).send({ error: "payload_too_large", message: `file exceeds ${cfg.maxFileBytes} bytes` });
    }
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: err.code ?? "bad_request", message: err.message });
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send({ error: "internal", message: "internal error" });
  });

  const requireApiKey = async (req: FastifyRequest, reply: FastifyReply) => {
    const auth = req.headers.authorization;
    const given = (req.headers["x-api-key"] as string | undefined) ?? (auth?.startsWith("Bearer ") ? auth.slice(7) : undefined);
    if (!given || !timingSafeEqual(digest(given), apiKeyDigest)) {
      return reply.code(401).send({ error: "unauthorized", message: "missing or invalid API key" });
    }
  };

  const packId = (req: FastifyRequest): string => {
    const id = (req.params as { id: string }).id;
    if (!PACK_ID_RE.test(id)) throw notFound(`unknown pack ${id}`);
    return id;
  };

  const run = (id: string): Promise<RunResult> => runStoredPack(store, id, cfg.codeHash);

  const storedReport = async (id: string): Promise<Report> => {
    const report = await store.report(id);
    if (report) return report;
    if (!(await store.manifest(id))) throw notFound(`unknown pack ${id}`);
    throw new HttpError(409, "not_run", `pack ${id} has not been run; POST /packs/${id}/run first`);
  };

  app.get("/health", async () => ({ status: "ok", code_hash: cfg.codeHash }));

  app.post("/packs", async (req, reply) => {
    if (!req.isMultipart()) throw new HttpError(415, "unsupported_media_type", "expected multipart/form-data");
    let manifestRaw: string | undefined;
    const files = new Map<string, Uint8Array>();
    for await (const part of req.parts()) {
      if (part.type === "file") {
        const bytes = await part.toBuffer(); // throws 413 past the size limit
        if (part.fieldname === "manifest") {
          manifestRaw = bytes.toString("utf8");
          continue;
        }
        const name = part.filename;
        if (!name || !SAFE_NAME.test(name)) throw unprocessable(`unsafe file name "${name}"`);
        if (files.has(name)) throw unprocessable(`file ${name} uploaded twice`);
        files.set(name, new Uint8Array(bytes));
      } else if (part.fieldname === "manifest") {
        manifestRaw = String(part.value);
      }
    }
    if (manifestRaw === undefined) throw unprocessable("missing manifest (field or file named 'manifest')");
    let raw: unknown;
    try {
      raw = JSON.parse(manifestRaw);
    } catch {
      throw unprocessable("manifest is not valid JSON");
    }
    const manifest = parseManifest(raw);
    const listed = new Set(manifest.files.map((f) => f.name));
    const extra = [...files.keys()].filter((n) => !listed.has(n));
    if (extra.length) throw unprocessable(`files not listed in manifest: ${extra.join(", ")}`);
    // Files listed but not uploaded are allowed; C01 fails them ("Files not received").

    const id = newPackId();
    const secret = newPackSecret();
    await store.create(id, manifest, secret, files);
    req.log.info({ pack_id: id, asset_id: manifest.asset_id, files: files.size }, "pack uploaded");
    return reply.code(201).send({
      pack_id: id,
      asset_id: manifest.asset_id,
      pack_secret: hex(secret),
      files_received: [...files.keys()].sort(),
      note: "pack_secret is shown once. Keep it: with the documents it lets anyone replay this pack.",
    });
  });

  app.post("/packs/:id/run", async (req) => {
    const id = packId(req);
    const { report } = await run(id);
    await store.saveReport(id, report);
    req.log.info({ pack_id: id, asset_id: report.asset_id, overall: report.overall, evidence_root: report.evidence_root }, "pack run");
    return report;
  });

  app.get("/packs/:id/report", { preHandler: requireApiKey }, async (req) => storedReport(packId(req)));

  app.get("/packs/:id/proof/:record_id", { preHandler: requireApiKey }, async (req) => {
    const id = packId(req);
    const recordId = (req.params as { record_id: string }).record_id;
    const report = await storedReport(id);
    const { tree } = await run(id);
    if (hex(tree.root) !== report.evidence_root) {
      throw new HttpError(409, "stale_report", `stored report for ${id} no longer matches; POST /packs/${id}/run again`);
    }
    if (!tree.records.some((r) => r.record_id === recordId)) throw notFound(`unknown record ${recordId}`);
    return { pack_id: id, record_id: recordId, ...proofFor(tree, recordId) };
  });

  return app;
}
