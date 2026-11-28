// pnpm devnet:enclave — run the LOCAL enclave service (dstack simulator + local Quoting
// Service on 127.0.0.1) against the cluster in .devnet/env (devnet). Foreground; Ctrl-C stops it.
//
// The enclave gets only what it needs, the same variables as
//   bash -c 'set -a; . .devnet/env; . .devnet/enclave-secrets; set +a; exec pnpm --filter @inquest/enclave start'
// RPC_URL, SAS_CREDENTIAL, SAS_SCHEMA, GATE_PROGRAM_ID (from .devnet/env), ENCLAVE_PUBLISH_TOKEN + API_KEY
// (.devnet/enclave-secrets, created on first use, mode 0600), ENCLAVE_DATA_DIR (.devnet/enclave-data),
// INQUEST_CODE_HASH (HEAD; must be committed), DSTACK_SIMULATOR_ENDPOINT (default http://127.0.0.1:8090),
// and, if set in the shell, ENCLAVE_QE_URL, ENCLAVE_PORT, ENCLAVE_HOST, RPC_WS_URL.
// No key file path is passed: the enclave's key comes from dstack GetKey.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DEVNET_PATHS, REPO_ROOT } from "./devnet/args.js";
import { enclaveEnv, ensureEnclaveSecrets } from "./devnet/enclave.js";
import { isEnclaveEnv, readDevnetEnv } from "./devnet/env.js";
import { codePathsFor } from "./local/stack-env.js";

function main(): void {
  const file = readDevnetEnv(DEVNET_PATHS.env);
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  const dirty = execFileSync("git", ["status", "--porcelain", "--", ...codePathsFor(true)], { cwd: REPO_ROOT, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  if (dirty.length && process.env.INQUEST_ALLOW_DIRTY !== "1") {
    throw new Error(`report-producing or enclave code has uncommitted changes; the enclave would claim code_hash ${head} for other code:\n  ${dirty.join("\n  ")}\ncommit first.`);
  }
  if (isEnclaveEnv(file) && file.INQUEST_CODE_HASH !== head) {
    process.stderr.write(
      `devnet:enclave: WARNING the enclave was registered for code_hash ${file.INQUEST_CODE_HASH}, HEAD is ${head}.\n` +
        `  devnet:demo will refuse until you either check out ${file.INQUEST_CODE_HASH} and restart, or re-register this code:\n` +
        "  pnpm devnet:setup --enclave-url <url> --rotate\n",
    );
  }
  const { env: secrets, created } = ensureEnclaveSecrets(DEVNET_PATHS.secrets);
  if (created) process.stderr.write(`devnet:enclave: created ${DEVNET_PATHS.secrets} (ENCLAVE_PUBLISH_TOKEN, API_KEY; mode 0600)\n`);
  const env = enclaveEnv(file, secrets, process.env, head, DEVNET_PATHS.enclaveData);
  mkdirSync(env.ENCLAVE_DATA_DIR!, { recursive: true, mode: 0o700 });
  process.stderr.write(
    `devnet:enclave: RPC ${env.RPC_URL}, code_hash ${head}, simulator ${env.DSTACK_SIMULATOR_ENDPOINT}, data ${env.ENCLAVE_DATA_DIR}\n`,
  );
  const enclaveDir = join(REPO_ROOT, "enclave");
  const child = spawn(process.execPath, ["--import", "tsx", "src/bin/enclave.ts"], { cwd: enclaveDir, env, stdio: "inherit" });
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig));
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 130 : 1)));
}

try {
  main();
} catch (e) {
  process.stderr.write(`devnet:enclave FAILED: ${(e as Error).message}\n`);
  process.exitCode = 1;
}
