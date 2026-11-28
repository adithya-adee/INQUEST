// Startup preflight for the dstack guest-agent socket.
//
// The image runs as the non-root `node` user (uid 1000). The enclave needs
// read+write on /var/run/dstack.sock to call GetKey/GetQuote. If the host's
// socket is root-only, fail fast with a clear message (instead of a cryptic
// EACCES from the SDK) that names the compose override to use.
import { accessSync, constants, existsSync, statSync } from "node:fs";

/** Same search order as @phala/dstack-sdk. */
export const DSTACK_SOCKET_PATHS = [
  "/var/run/dstack.sock",
  "/run/dstack.sock",
  "/var/run/dstack/dstack.sock",
  "/run/dstack/dstack.sock",
] as const;

export interface FsProbe {
  exists(p: string): boolean;
  /** Throws (e.g. EACCES) unless the current user can read and write `p`. */
  accessRw(p: string): void;
  /** uid, gid and permission bits of `p`. */
  stat(p: string): { uid: number; gid: number; mode: number };
}

export const realFs: FsProbe = {
  exists: (p) => existsSync(p),
  accessRw: (p) => accessSync(p, constants.R_OK | constants.W_OK),
  stat: (p) => {
    const s = statSync(p);
    return { uid: s.uid, gid: s.gid, mode: s.mode };
  },
};

export class DstackSocketError extends Error {
  override name = "DstackSocketError";
}

const OVERRIDE_HINT =
  'If the platform socket is root-only, add to the service in enclave/docker-compose.yml either `group_add: ["<socket gid>"]` ' +
  '(preferred) or `user: "0:0"`, then re-render the compose (this changes the measured compose hash).';

/**
 * Returns "simulator" when DSTACK_SIMULATOR_ENDPOINT is set, otherwise the
 * socket path the SDK will use; throws DstackSocketError when it is missing or
 * not usable by the current user.
 */
export function preflightDstackSocket(
  env: NodeJS.ProcessEnv = process.env,
  fs: FsProbe = realFs,
  ids: { uid: number; gid: number } = { uid: process.getuid?.() ?? -1, gid: process.getgid?.() ?? -1 },
): string {
  if (env.DSTACK_SIMULATOR_ENDPOINT?.trim()) return "simulator";
  const path = DSTACK_SOCKET_PATHS.find((p) => fs.exists(p));
  if (!path) {
    throw new DstackSocketError(
      `no dstack socket found (looked at ${DSTACK_SOCKET_PATHS.join(", ")}). ` +
        "Mount it: volumes: - /var/run/dstack.sock:/var/run/dstack.sock (or set DSTACK_SIMULATOR_ENDPOINT for local development).",
    );
  }
  try {
    fs.accessRw(path);
  } catch (e) {
    let owner = "";
    try {
      const s = fs.stat(path);
      owner = ` (socket owner ${s.uid}:${s.gid}, mode ${(s.mode & 0o777).toString(8).padStart(3, "0")})`;
    } catch {
      /* stat is best effort */
    }
    throw new DstackSocketError(
      `dstack socket ${path} is not readable/writable by uid ${ids.uid} gid ${ids.gid}${owner}: ` +
        `${(e as NodeJS.ErrnoException).code ?? (e as Error).message}. ${OVERRIDE_HINT}`,
    );
  }
  return path;
}
