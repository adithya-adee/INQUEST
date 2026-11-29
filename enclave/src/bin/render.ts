// inquest-render: supervisor for the Render.com "TEE server" (enclave/Dockerfile.render,
// docs/render.md). One container, three parts:
//   1. dstack simulator (child process, unix socket in a private tmp dir, private app keys)
//   2. local Quoting Service (in this process, 127.0.0.1 only; dev PKI from secret files)
//   3. enclave service (child process, 0.0.0.0:$PORT)
// It checks everything first (src/render.ts) and starts nothing if a check fails. If any part
// dies it stops the rest and exits non-zero, so Render restarts the container. SIGTERM/SIGINT
// stop everything cleanly. Child output is passed through with secret values redacted.
// This is a SIMULATED TEE on an ordinary server: the quote chains to the INQUEST dev root, not Intel.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { forceHttp1 } from "@inquest/publisher/http1";
import { createQeServer } from "../dev-qe/server.js";
import {
  DEFAULT_CODE_HASH_FILE,
  RENDER_QE_PORT,
  RenderConfigError,
  enclaveChildEnv,
  loadSecretFiles,
  prepareSimulatorRun,
  redactor,
  renderConfig,
  type RenderConfig,
  type SecretFiles,
} from "../render.js";

forceHttp1();

const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ msg: `inquest-render: ${msg}`, ...extra }));
const fail = (msg: string, code = 78): never => {
  console.error(`inquest-render: ${msg}`);
  process.exit(code); // 78 = EX_CONFIG
};

const readBaked = (): string | undefined => {
  try {
    return readFileSync(process.env.INQUEST_CODE_HASH_FILE?.trim() || DEFAULT_CODE_HASH_FILE, "utf8");
  } catch {
    return undefined;
  }
};

let cfg: RenderConfig;
let files: SecretFiles;
try {
  cfg = renderConfig(process.env, readBaked());
  files = loadSecretFiles(cfg.secretsDir, cfg.simAssets);
} catch (e) {
  if (e instanceof RenderConfigError) fail(e.message);
  throw e;
}
const redact = redactor(cfg.secrets);

log("checks passed", {
  port: cfg.port,
  code_hash: cfg.codeHash,
  code_hash_from: cfg.codeHashSources,
  rpc_host: cfg.rpcHost,
  enclave_pubkey: files.appkeys.pubkey,
  appkeys_sha256: files.appkeys.fingerprint,
  dev_root_fingerprint: files.rootFingerprint,
  writes_require_api_key: cfg.requireApiKeyForWrites,
  data_dir: `${cfg.dataDir} (ephemeral on Render: sealed packs are lost on restart)`,
});

const runDir = mkdtempSync(join(tmpdir(), "inquest-sim-")); // 0700
const children = new Map<string, ChildProcess>();
let stopping = false;
const qe = createQeServer(files.pki);

function pipe(name: string, child: ChildProcess): void {
  for (const [stream, out] of [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ] as const) {
    if (!stream) continue;
    createInterface({ input: stream }).on("line", (line) => out.write(`[${name}] ${redact(line)}\n`));
  }
}

function cleanup(): void {
  rmSync(runDir, { recursive: true, force: true }); // holds the copy of appkeys.json
}

function shutdown(code: number, why: string): void {
  if (stopping) return;
  stopping = true;
  (code ? console.error : console.log)(`inquest-render: stopping (${why})`);
  qe.close();
  for (const c of children.values()) if (c.exitCode === null && c.signalCode === null) c.kill("SIGTERM");
  const done = () => {
    cleanup();
    process.exit(code);
  };
  const timer = setTimeout(() => {
    for (const c of children.values()) c.kill("SIGKILL");
    done();
  }, 10_000);
  timer.unref();
  const wait = [...children.values()].filter((c) => c.exitCode === null && c.signalCode === null);
  if (!wait.length) return done();
  let left = wait.length;
  for (const c of wait) c.once("exit", () => --left === 0 && done());
}

function start(name: string, cmd: string, args: string[], opts: { cwd: string; env: Record<string, string> }): ChildProcess {
  const child = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
  children.set(name, child);
  pipe(name, child);
  child.on("error", (e) => shutdown(1, `${name} failed to start: ${e.message}`));
  child.on("exit", (code, signal) => {
    if (!stopping) shutdown(1, `${name} exited (${signal ?? `code ${code}`})`);
  });
  return child;
}

async function until(what: string, probe: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!stopping && Date.now() < end) {
    if (await probe().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!stopping) shutdown(1, `${what} did not come up within ${timeoutMs / 1000}s`);
  await new Promise(() => {}); // shutdown exits the process
}

const simAnswers = (socket: string) =>
  new Promise<boolean>((resolve) => {
    const req = request({ socketPath: socket, path: "/Version", method: "POST", headers: { "content-type": "application/json" }, timeout: 2000 }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 500) < 500);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => req.destroy());
    req.end("{}");
  });

const httpOk = async (url: string) => (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;

process.on("SIGTERM", () => shutdown(0, "SIGTERM"));
process.on("SIGINT", () => shutdown(0, "SIGINT"));

// 1. dstack simulator
const { socket, binary } = prepareSimulatorRun(cfg.simAssets, files.appkeysPath, runDir);
start("simulator", binary, ["-c", join(runDir, "override.toml")], {
  cwd: runDir,
  // RUST_LOG: the simulator logs every request at info; DSTACK_SIM_LOG=info brings that back.
  env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/home/node", RUST_LOG: process.env.DSTACK_SIM_LOG?.trim() || "warn" },
});
await until("dstack simulator", () => simAnswers(socket), 30_000);
log("dstack simulator ready", { socket: "<private tmp dir>/dstack.sock" });

// 2. Quoting Service (in process, loopback only)
await new Promise<void>((resolve, reject) => {
  qe.once("error", reject);
  qe.listen(RENDER_QE_PORT, "127.0.0.1", () => resolve());
}).catch((e: Error) => shutdown(1, `quoting service: ${e.message}`));
qe.on("error", (e) => shutdown(1, `quoting service: ${e.message}`));
log("quoting service ready", { host: "127.0.0.1", port: RENDER_QE_PORT, dev_root_fingerprint: files.rootFingerprint });

// 3. enclave service
const enclaveDir = fileURLToPath(new URL("../../", import.meta.url));
start("enclave", process.execPath, ["--import", "tsx", "src/bin/enclave.ts"], { cwd: enclaveDir, env: enclaveChildEnv(cfg, socket) });
await until("enclave service", () => httpOk(`http://127.0.0.1:${cfg.port}/health`), 120_000);
log("ready", { port: cfg.port, enclave_pubkey: files.appkeys.pubkey, code_hash: cfg.codeHash });
