// Service configuration and the code_hash guard (plan §3.6, §7).
//
// code_hash = the git commit of the code producing reports. The service refuses to
// start without INQUEST_CODE_HASH, if it does not match HEAD, or if the code that
// shapes report bytes has uncommitted changes. INQUEST_ALLOW_DIRTY=1 relaxes only
// the dirty-tree check, for local dev, and logs a loud warning. Demo and replay
// runs must never set it.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Paths whose contents determine report bytes. Changes elsewhere (docs, fixtures) don't. */
export const CODE_PATHS = ["evidence-api", "packages/core", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"];

export const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
const CODE_HASH_RE = /^[0-9a-f]{7,40}$/;

export interface Config {
  apiKey: string;
  packSecretKey: string;
  codeHash: string;
  dataDir: string;
  host: string;
  port: number;
  maxFileBytes: number;
  allowDirty: boolean;
}

export interface GitProbe {
  /** Full HEAD commit, or null if git or the repo is unavailable. */
  head(): string | null;
  /** `git status --porcelain` lines for CODE_PATHS, or null if unavailable. */
  dirty(): string[] | null;
}

export class ConfigError extends Error {}

const git = (args: string[]): string | null => {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
};

export const realGit: GitProbe = {
  head: () => git(["rev-parse", "HEAD"])?.trim() ?? null,
  dirty: () => {
    const out = git(["status", "--porcelain", "--", ...CODE_PATHS]);
    return out === null ? null : out.split("\n").filter(Boolean);
  },
};

type Env = Record<string, string | undefined>;
type Warn = (msg: string) => void;

const required = (env: Env, k: string): string => {
  const v = env[k]?.trim();
  if (!v) throw new ConfigError(`${k} is not set; refusing to start (see .env.example)`);
  return v;
};

export function loadConfig(env: Env, probe: GitProbe = realGit, warn: Warn = console.error): Config {
  const codeHash = required(env, "INQUEST_CODE_HASH").toLowerCase();
  if (!CODE_HASH_RE.test(codeHash)) {
    throw new ConfigError(`INQUEST_CODE_HASH must be a git commit (7-40 lowercase hex), got "${codeHash}"`);
  }
  const allowDirty = env.INQUEST_ALLOW_DIRTY === "1";

  const head = probe.head();
  if (head === null) throw new ConfigError("cannot read git HEAD; code_hash cannot be verified, refusing to start");
  if (!head.startsWith(codeHash)) {
    throw new ConfigError(`INQUEST_CODE_HASH ${codeHash} does not match HEAD ${head}; set it to $(git rev-parse HEAD)`);
  }
  const dirty = probe.dirty();
  if (dirty === null) throw new ConfigError("cannot read git status; refusing to start");
  if (dirty.length) {
    if (!allowDirty) {
      throw new ConfigError(
        `working tree has uncommitted changes to report-producing code; commit them or set INQUEST_ALLOW_DIRTY=1 (dev only):\n  ${dirty.join("\n  ")}`,
      );
    }
    warn(
      [
        "!".repeat(72),
        "!! INQUEST_ALLOW_DIRTY=1: running with UNCOMMITTED code changes.",
        `!! Reports will claim code_hash ${codeHash}, but that is NOT the code running.`,
        "!! Dev only. Never use this for demo, publishing or replay.",
        ...dirty.map((l) => `!!   ${l}`),
        "!".repeat(72),
      ].join("\n"),
    );
  }

  const urlPort = new URL(env.EVIDENCE_API_URL || "http://localhost:8000").port; // "" for scheme default
  const port = Number(env.PORT || urlPort || 8000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new ConfigError(`invalid port ${port}`);
  const maxFileBytes = env.MAX_FILE_BYTES ? Number(env.MAX_FILE_BYTES) : DEFAULT_MAX_FILE_BYTES;
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes <= 0) throw new ConfigError("MAX_FILE_BYTES must be a positive integer");

  return {
    apiKey: required(env, "API_KEY"),
    packSecretKey: required(env, "PACK_SECRET_KEY"),
    codeHash,
    dataDir: resolve(env.DATA_DIR ?? resolve(REPO_ROOT, "data")),
    host: env.HOST ?? "127.0.0.1",
    port,
    maxFileBytes,
    allowDirty,
  };
}
