// The full enclave service: the evidence API's routes (POST /packs, /run,
// /report, /proof; evidence-api buildPackApp, unchanged) over sealed storage,
// with the enclave's own routes (/health, /attestation, /publish; server.ts)
// in front of them on one HTTP server. With an AssetIndex, also the web's
// /assets/* and /packs/{id}/bundle routes (asset-routes.ts).
import { createServer, type Server } from "node:http";
import { DEFAULT_MAX_FILE_BYTES, buildPackApp, type PackBackend } from "@inquest/evidence-api";
import type { AssetIndex } from "./asset-index.js";
import { registerAssetRoutes } from "./asset-routes.js";
import { handler, type ServerDeps } from "./server.js";

export interface PackDeps {
  backend: PackBackend;
  /** x-api-key for GET /packs/{id}/report and /proof (as in the evidence API). */
  apiKey: string;
  maxFileBytes?: number;
  /** Latest pack and last publish per asset, for a stateless web tier (asset-routes.ts). */
  assets?: AssetIndex;
}

export type EnclaveService = Awaited<ReturnType<typeof buildPackApp>>;

export async function createEnclaveService(deps: Omit<ServerDeps, "fallback"> & { packs: PackDeps }): Promise<EnclaveService> {
  const { packs, ...server } = deps;
  const app = await buildPackApp(
    { apiKey: packs.apiKey, codeHash: deps.attestation.code_hash, maxFileBytes: packs.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES },
    packs.backend,
    {
      serverFactory: (fastifyHandler) => {
        const h = handler({ ...server, fallback: (req, res) => fastifyHandler(req, res) });
        return createServer((req, res) => void h(req, res)) as Server;
      },
    },
  );
  if (packs.assets) registerAssetRoutes(app, { index: packs.assets, backend: packs.backend, apiKey: packs.apiKey });
  return app;
}
