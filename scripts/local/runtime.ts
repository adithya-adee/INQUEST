// Process, key and RPC helpers for the local stack (side effects live here).
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createServer } from "node:net";
import { createSolanaRpc, lamports, type Address, type Signature } from "@solana/kit";
import { assertNotMainnet } from "@inquest/publisher";
import { LOCAL_HOST, PATHS } from "./paths.js";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The local stack only ever talks to this machine. */
export function assertLocalUrl(url: string): void {
  assertNotMainnet(url);
  const h = new URL(url).hostname;
  if (h !== LOCAL_HOST && h !== "localhost" && h !== "[::1]") throw new Error(`local stack refuses non-local URL ${url}`);
}

/** Fresh ed25519 key in Solana CLI JSON form (64 bytes: seed || pubkey), written 0600. */
export function writeNewKey(path: string): void {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const d = Buffer.from(privateKey.export({ format: "jwk" }).d as string, "base64url");
  const x = Buffer.from(publicKey.export({ format: "jwk" }).x as string, "base64url");
  if (d.length !== 32 || x.length !== 32) throw new Error("unexpected ed25519 key size");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify([...d, ...x]) + "\n", { mode: 0o600 });
}

// --- background processes ----------------------------------------------------

export type Pids = Partial<Record<"validator" | "api", number>>;

export function readPids(): Pids {
  try {
    return JSON.parse(readFileSync(PATHS.pids, "utf8")) as Pids;
  } catch {
    return {};
  }
}

export function writePids(p: Pids): void {
  mkdirSync(dirname(PATHS.pids), { recursive: true });
  writeFileSync(PATHS.pids, JSON.stringify(p) + "\n");
}

/** True only for a live process we may signal (EPERM means it isn't ours). */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Substring that identifies each process local:up starts (checked against `ps` before signalling). */
export const PROCESS_MARKERS: Record<keyof Pids, string> = {
  validator: "solana-test-validator",
  api: "src/server.ts",
};

/** The process's command line, or null if it can't be read. */
export function processCommand(pid: number): string | null {
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * A saved pid is only ours if it is alive AND still runs the program we started.
 * After a crash or reboot the OS may have reused the pid for something else.
 */
export function isOurProcess(name: keyof Pids, pid: number, command: (p: number) => string | null = processCommand): boolean {
  if (!isAlive(pid)) return false;
  const cmd = command(pid);
  return cmd !== null && cmd.includes(PROCESS_MARKERS[name]);
}

/** Start a detached process group, stdout+stderr to `logFile`. Returns its pid. */
export function startBackground(cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; logFile: string }): number {
  mkdirSync(dirname(opts.logFile), { recursive: true });
  const fd = openSync(opts.logFile, "w");
  const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, detached: true, stdio: ["ignore", fd, fd] });
  if (child.pid === undefined) throw new Error(`failed to start ${cmd}`);
  child.unref();
  return child.pid;
}

/** SIGTERM the process group, then SIGKILL after `graceMs`. */
export async function stopGroup(pid: number, graceMs = 10_000): Promise<void> {
  const signal = (s: NodeJS.Signals) => {
    try {
      process.kill(-pid, s);
    } catch {
      try {
        process.kill(pid, s);
      } catch {
        /* already gone */
      }
    }
  };
  if (!isAlive(pid)) return;
  signal("SIGTERM");
  const until = Date.now() + graceMs;
  while (isAlive(pid) && Date.now() < until) await sleep(200);
  if (isAlive(pid)) signal("SIGKILL");
}

export function tailFile(path: string, lines = 20): string {
  if (!existsSync(path)) return "";
  return readFileSync(path, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
}

export function removeIfExists(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

// --- RPC ---------------------------------------------------------------------

export async function rpcHealthy(rpcUrl: string): Promise<boolean> {
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
      signal: AbortSignal.timeout(2_000),
    });
    const body = (await res.json()) as { result?: string };
    return body.result === "ok";
  } catch {
    return false;
  }
}

export async function waitFor(what: string, check: () => Promise<boolean>, timeoutMs: number, alive?: () => boolean): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check()) return;
    if (alive && !alive()) throw new Error(`${what}: process exited before it was ready`);
    await sleep(500);
  }
  throw new Error(`${what}: not ready after ${timeoutMs / 1000}s`);
}

export async function confirmSignature(rpcUrl: string, sig: Signature, timeoutMs = 30_000): Promise<void> {
  const rpc = createSolanaRpc(rpcUrl);
  await waitFor(`signature ${sig}`, async () => {
    const { value } = await rpc.getSignatureStatuses([sig]).send();
    const s = value[0];
    if (s?.err) throw new Error(`transaction ${sig} failed: ${JSON.stringify(s.err)}`);
    return s?.confirmationStatus === "confirmed" || s?.confirmationStatus === "finalized";
  }, timeoutMs);
}

export async function airdrop(rpcUrl: string, to: Address, sol: bigint): Promise<void> {
  assertLocalUrl(rpcUrl);
  const rpc = createSolanaRpc(rpcUrl);
  const sig = await rpc.requestAirdrop(to, lamports(sol * 1_000_000_000n), { commitment: "confirmed" }).send();
  await confirmSignature(rpcUrl, sig);
}

export async function isExecutable(rpcUrl: string, program: Address): Promise<boolean> {
  const { value } = await createSolanaRpc(rpcUrl).getAccountInfo(program, { encoding: "base64" }).send();
  return value?.executable === true;
}

export async function transactionLogs(rpcUrl: string, sig: Signature): Promise<string[]> {
  const rpc = createSolanaRpc(rpcUrl);
  const tx = await rpc
    .getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0, encoding: "json" })
    .send();
  return [...(tx?.meta?.logMessages ?? [])];
}

/** True when nothing listens on 127.0.0.1:<port>. */
export function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, LOCAL_HOST, () => srv.close(() => resolve(true)));
  });
}
