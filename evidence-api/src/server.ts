// Entry point. Exits non-zero (and never listens) if the config or code_hash guard fails.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ConfigError, REPO_ROOT, loadConfig } from "./config.js";
import { buildApp } from "./app.js";

// Load <repo>/.env unless INQUEST_ENV_FILE points elsewhere ("none" disables it).
// Variables already in the environment win.
const envFile = process.env.INQUEST_ENV_FILE ?? resolve(REPO_ROOT, ".env");
if (envFile !== "none" && existsSync(envFile)) process.loadEnvFile(envFile);

let cfg;
try {
  cfg = loadConfig(process.env);
} catch (e) {
  if (e instanceof ConfigError) {
    console.error(`evidence-api: ${e.message}`);
    process.exit(1);
  }
  throw e;
}

const app = await buildApp(cfg, { logger: true });
await app.listen({ host: cfg.host, port: cfg.port });
app.log.info({ code_hash: cfg.codeHash, data_dir: cfg.dataDir, allow_dirty: cfg.allowDirty }, "evidence-api ready");
