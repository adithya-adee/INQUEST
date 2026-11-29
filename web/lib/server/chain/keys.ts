// Keypairs for chain mode. <NAME>_JSON holds the keypair itself (the 64-byte JSON array a Solana
// keypair file contains), for hosts with no files such as Vercel; otherwise <NAME> is a path to such a
// file, as before. _JSON wins when both are set. The key bytes are never logged or put in an error.
import "server-only";
import { createKeyPairSignerFromBytes, type KeyPairSigner } from "@solana/kit";
import { loadKeypairFromEnv } from "@inquest/publisher";

type Env = Record<string, string | undefined>;

/** The 64 bytes from <name>_JSON. Errors say what is wrong, never what the value was. */
export function keypairBytesFromJson(name: string, raw: string): Uint8Array {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${name}_JSON is not valid JSON; paste the keypair file's contents, a JSON array of 64 numbers`);
  }
  if (!Array.isArray(parsed) || parsed.length !== 64 || !parsed.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
    throw new Error(`${name}_JSON must be a JSON array of 64 bytes (0-255), as in a Solana keypair file`);
  }
  return Uint8Array.from(parsed as number[]);
}

export async function signerFromEnv(name: string, env: Env): Promise<KeyPairSigner> {
  const json = env[`${name}_JSON`]?.trim();
  if (json) return createKeyPairSignerFromBytes(keypairBytesFromJson(name, json));
  return loadKeypairFromEnv(name, env as NodeJS.ProcessEnv);
}
