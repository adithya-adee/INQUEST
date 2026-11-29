// The upload limit for a pack zip, shared by the server check and the Console's copy, so the message
// always states the limit that is enforced. On Vercel a function's request body is capped at about
// 4.5 MB, so the default there is 4 MB; elsewhere 20 MB (the unzip limit). MAX_UPLOAD_MB overrides.

const MB = 1024 * 1024;

/** The unzip limit (lib/server/unzip.ts ZIP_LIMITS.maxZipBytes); an upload can't be larger. */
export const UNZIP_MAX_BYTES = 20 * MB;
export const VERCEL_DEFAULT_UPLOAD_BYTES = 4 * MB;

/** A size as the copy shows it: "1.3 MB". */
export const mb = (n: number) => `${(n / MB).toFixed(1)} MB`;

/** A limit as the copy shows it: "20 MB", "4 MB", "2.5 MB". */
export const mbLimit = (n: number) => `${Number((n / MB).toFixed(1))} MB`;

/** The upload limit in bytes for this environment. Throws on a bad MAX_UPLOAD_MB. */
export function uploadLimitBytes(env: Record<string, string | undefined>): number {
  const raw = env.MAX_UPLOAD_MB?.trim();
  if (!raw) return env.VERCEL ? VERCEL_DEFAULT_UPLOAD_BYTES : UNZIP_MAX_BYTES;
  const n = Number(raw);
  if (!/^\d+(\.\d+)?$/.test(raw) || !(n > 0) || n * MB > UNZIP_MAX_BYTES) {
    throw new Error(`MAX_UPLOAD_MB must be a number of megabytes above 0 and at most ${mbLimit(UNZIP_MAX_BYTES)}, got "${raw}"`);
  }
  return Math.floor(n * MB);
}

/** The message for a zip over the limit (server and client say the same). */
export const tooLargeMessage = (size: number, limit: number, about = false) =>
  `That zip is ${about ? "about " : ""}${mb(size)}. Packs can be up to ${mbLimit(limit)}.`;
