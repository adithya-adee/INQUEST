// Public surface for other workspace packages (the enclave). The service entry is server.ts.
export { buildApp, buildPackApp, runStoredPack, type AppConfig, type PackAppConfig } from "./app.js";
export { DEFAULT_MAX_FILE_BYTES } from "./config.js";
export { ManifestError, ingest, loadPackDir, parseManifest, type Pack, type PackFile } from "./ingest.js";
export { runPipeline, type RunResult } from "./pipeline.js";
export { PACK_ID_RE, PackStore, diskBackend, newPackId, type PackBackend } from "./store.js";
