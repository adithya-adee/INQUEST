// The code_hash probe for Replay. In a clone of the repo that is evidence-api's realGit (HEAD and the
// status of the report-producing paths). A Vercel function has no .git and no git binary; there the
// deployment's own commit (VERCEL_GIT_COMMIT_SHA, a system variable Vercel sets from the commit it
// built, from a clean checkout) stands in for HEAD.
import "server-only";
import type { GitProbe } from "@inquest/evidence-api/src/config";

const SHA_RE = /^[0-9a-f]{40}$/;

export function gitProbe(real: GitProbe, env: Record<string, string | undefined> = process.env): GitProbe {
  const head = real.head();
  if (head !== null) return real;
  const sha = env.VERCEL_GIT_COMMIT_SHA?.trim().toLowerCase();
  if (!env.VERCEL || !sha || !SHA_RE.test(sha)) return real;
  return { head: () => sha, dirty: () => [] };
}
