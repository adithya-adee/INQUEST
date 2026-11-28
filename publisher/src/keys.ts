// Keypair loading. Paths come from env vars at runtime only; keypairs live
// outside the repo (Solana CLI JSON: array of 64 bytes).
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { createKeyPairSignerFromBytes, type KeyPairSigner } from "@solana/kit";

export function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? homedir() + p.slice(1) : p;
}

export function requireEnv(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`missing env var ${name}`);
  return v;
}

export async function loadKeypairFromEnv(name: string, env: NodeJS.ProcessEnv = process.env): Promise<KeyPairSigner> {
  const path = expandHome(requireEnv(name, env));
  const raw: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!Array.isArray(raw) || raw.length !== 64 || !raw.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
    throw new Error(`${name}: expected a JSON array of 64 bytes`);
  }
  return createKeyPairSignerFromBytes(Uint8Array.from(raw as number[]));
}
