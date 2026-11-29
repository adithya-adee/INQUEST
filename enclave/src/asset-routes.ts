// Routes over the asset index and the sealed packs, for the web server (server to server, never a
// browser). All need the x-api-key (API_KEY), like GET /packs/{id}/report.
//   GET /assets/latest                 -> {assets: AssetEntry[]} (sorted by asset_id)
//   GET /assets/{asset_id}/latest      -> AssetEntry, 404 if the asset has none
//   PUT /assets/{asset_id}/latest      body {pack_id, source: {kind, name}} -> AssetEntry
//                                      the pack must have been run, and its report be for asset_id
//   GET /packs/{id}/bundle             -> {pack_id, pack_secret, files: {name: base64}}
//                                      manifest.json and the stored documents, for replay
import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { hex, sha256 } from "@inquest/core";
import { PACK_ID_RE, parseManifest, type PackBackend } from "@inquest/evidence-api";
import { isValidAssetId } from "@inquest/publisher";
import { isSourceLabel, type AssetIndex } from "./asset-index.js";

export interface AssetRouteDeps {
  index: AssetIndex;
  backend: PackBackend;
  apiKey: string;
}

const digest = (s: string) => sha256(Buffer.from(s, "utf8"));

const fail = (reply: FastifyReply, status: number, error: string, message: string) => reply.code(status).send({ error, message });

export function registerAssetRoutes(app: FastifyInstance, d: AssetRouteDeps): void {
  const keyDigest = digest(d.apiKey);
  const requireApiKey = async (req: FastifyRequest, reply: FastifyReply) => {
    const given = req.headers["x-api-key"];
    if (typeof given !== "string" || !timingSafeEqual(digest(given), keyDigest)) {
      return fail(reply, 401, "unauthorized", "missing or invalid API key");
    }
  };
  const assetParam = (req: FastifyRequest) => (req.params as { asset_id: string }).asset_id;

  app.get("/assets/latest", { preHandler: requireApiKey }, async () => ({ assets: d.index.list() }));

  app.get("/assets/:asset_id/latest", { preHandler: requireApiKey }, async (req, reply) => {
    const assetId = assetParam(req);
    if (!isValidAssetId(assetId)) return fail(reply, 400, "bad_request", "invalid asset_id");
    return d.index.get(assetId) ?? fail(reply, 404, "not_found", `no pack recorded for ${assetId}`);
  });

  app.put("/assets/:asset_id/latest", { preHandler: requireApiKey }, async (req, reply) => {
    const assetId = assetParam(req);
    if (!isValidAssetId(assetId)) return fail(reply, 400, "bad_request", "invalid asset_id");
    const body = req.body as Record<string, unknown> | null;
    if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).sort().join() !== "pack_id,source") {
      return fail(reply, 400, "bad_request", "body must be {pack_id, source: {kind, name}}");
    }
    const packId = body.pack_id;
    if (typeof packId !== "string" || !PACK_ID_RE.test(packId)) return fail(reply, 400, "bad_request", "invalid pack_id");
    if (!isSourceLabel(body.source)) return fail(reply, 400, "bad_request", 'source must be {kind: "sample"|"upload", name}');
    const report = await d.backend.report(packId);
    if (!report) {
      if (!(await d.backend.manifest(packId))) return fail(reply, 404, "not_found", `unknown pack ${packId}`);
      return fail(reply, 409, "not_run", `pack ${packId} has not been run; POST /packs/${packId}/run first`);
    }
    if (report.asset_id !== assetId) {
      return fail(reply, 409, "asset_mismatch", `pack ${packId} is for ${report.asset_id}, not ${assetId}`);
    }
    return d.index.setLatest(assetId, { pack_id: packId, source: body.source, overall: report.overall });
  });

  app.get("/packs/:id/bundle", { preHandler: requireApiKey }, async (req, reply) => {
    const packId = (req.params as { id: string }).id;
    if (!PACK_ID_RE.test(packId)) return fail(reply, 404, "not_found", `unknown pack ${packId}`);
    const stored = await d.backend.manifest(packId);
    if (!stored) return fail(reply, 404, "not_found", `unknown pack ${packId}`);
    const manifest = parseManifest(stored);
    const files: Record<string, string> = { "manifest.json": Buffer.from(JSON.stringify(stored), "utf8").toString("base64") };
    for (const f of manifest.files) {
      const bytes = await d.backend.file(packId, f.name);
      if (bytes) files[f.name] = Buffer.from(bytes).toString("base64");
    }
    reply.header("cache-control", "no-store");
    return { pack_id: packId, pack_secret: hex(await d.backend.secret(packId)), files };
  });
}
