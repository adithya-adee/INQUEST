// inquest CLI. From the repo root:
//   pnpm inquest replay --pack <dir> --secret <hex> --asset <asset_id> [--source local --report <file>] [--json]
// Exit codes: 0 every field matches; 1 at least one mismatch; 2 could not replay (usage, I/O, source).
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { realGit, type GitProbe } from "./config.js";
import { ManifestError } from "./ingest.js";
import { replay, type ReplayResult } from "./replay/replay.js";
import { LocalReportSource } from "./replay/local.js";
import { DevnetSource, type DevnetOptions } from "./replay/devnet.js";
import { SourceError, type AttestationSource } from "./replay/source.js";
import { forceHttp1 } from "@inquest/publisher/http1";

export const USAGE = `Usage: inquest replay --pack <dir> --secret <hex> --asset <asset_id> [--source local --report <file>] [--json]

Re-runs the INQUEST pipeline on a local evidence pack with the sponsor's pack_secret
and compares the result with the attestation: inputs_hash, evidence_root, overall,
tier, nav_total_minor, plus asset_id and code_hash.

  --pack <dir>       pack folder (manifest.json + documents)
  --secret <hex>     pack_secret returned at upload (64 hex chars)
  --asset <id>       asset ID the attestation is for
  --source <name>    devnet (default) | local
  --report <file>    report JSON to compare against (with --source local)
  --json             machine-readable output

The devnet source reads RPC_URL (RPC_URL_FALLBACK if it fails), SAS_CREDENTIAL and
SAS_SCHEMA from the environment. Mainnet endpoints are refused.

Exit codes: 0 all match, 1 mismatch, 2 could not replay.`;

export interface CliDeps {
  git: GitProbe;
  out: (s: string) => void;
  err: (s: string) => void;
  /** Base for relative paths. pnpm runs root scripts from the root; INIT_CWD is where the user was. */
  cwd: string;
  /** Env and RPC for --source devnet; defaults to process.env and JSON-RPC. Tests inject both. */
  devnet?: DevnetOptions;
}

const defaultDeps = (): CliDeps => ({
  git: realGit,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  cwd: process.env.INIT_CWD ?? process.cwd(),
});

class UsageError extends Error {}

export function formatText(r: ReplayResult): string {
  const w = Math.max(...r.fields.map((f) => f.field.length));
  const lines = [`INQUEST replay  asset ${r.asset_id}  source ${r.source}`];
  if (r.expires_at !== undefined) lines.push(`attestation expires_at ${r.expires_at}`);
  lines.push("");
  for (const f of r.fields) {
    const name = f.field.padEnd(w);
    if (f.match) lines.push(`  ${name}  match     ${f.local}`);
    else {
      lines.push(`  ${name}  MISMATCH  attested ${f.attested}`);
      lines.push(`  ${" ".repeat(w)}            local    ${f.local}`);
    }
    if (f.note) lines.push(`  ${" ".repeat(w)}            (${f.note})`);
  }
  const bad = r.fields.filter((f) => !f.match);
  lines.push("");
  if (r.checkout) {
    lines.push("To replay at the attested code, run this yourself and replay again (nothing was checked out):");
    lines.push(`  ${r.checkout}`, "");
  }
  lines.push(r.ok ? "RESULT: MATCH (all fields)" : `RESULT: MISMATCH (${bad.map((f) => f.field).join(", ")})`);
  return lines.join("\n") + "\n";
}

function parse(argv: string[], cwd: string, devnet?: DevnetOptions) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        pack: { type: "string" },
        secret: { type: "string" },
        asset: { type: "string" },
        source: { type: "string", default: "devnet" },
        report: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const { values: v, positionals } = parsed;
  if (v.help) return { help: true as const };
  if (positionals[0] !== "replay" || positionals.length !== 1) {
    throw new UsageError(positionals.length ? `unknown command "${positionals.join(" ")}"` : "missing command");
  }
  for (const k of ["pack", "secret", "asset"] as const) if (!v[k]) throw new UsageError(`--${k} is required`);
  if (!/^[0-9a-fA-F]{64}$/.test(v.secret!)) throw new UsageError("--secret must be 64 hex characters (32 bytes)");

  let source: AttestationSource;
  if (v.source === "local") {
    if (!v.report) throw new UsageError("--source local needs --report <file>");
    source = new LocalReportSource(resolve(cwd, v.report));
  } else if (v.source === "devnet") {
    if (v.report) throw new UsageError("--report only applies to --source local");
    source = new DevnetSource(devnet);
  } else {
    throw new UsageError(`unknown --source "${v.source}" (expected local or devnet)`);
  }
  return {
    help: false as const,
    json: v.json!,
    input: { packDir: resolve(cwd, v.pack!), secret: Buffer.from(v.secret!, "hex"), assetId: v.asset!, source },
  };
}

export async function main(argv: string[], deps: CliDeps = defaultDeps()): Promise<number> {
  let args;
  try {
    args = parse(argv, deps.cwd, deps.devnet);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    deps.err(`inquest: ${e.message}\n\n${USAGE}\n`);
    return 2;
  }
  if (args.help) {
    deps.out(USAGE + "\n");
    return 0;
  }
  let result: ReplayResult;
  try {
    result = await replay({ ...args.input, git: deps.git });
  } catch (e) {
    const known = e instanceof SourceError || e instanceof ManifestError || (e as NodeJS.ErrnoException).code === "ENOENT" || e instanceof SyntaxError;
    if (!known) throw e;
    deps.err(`inquest replay: could not replay: ${(e as Error).message}\n`);
    return 2;
  }
  deps.out(args.json ? JSON.stringify(result, null, 2) + "\n" : formatText(result));
  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  // Before the devnet source fetches: Node 26's fetch would otherwise use HTTP/2 (see publisher/src/http1.ts).
  forceHttp1();
  process.exitCode = await main(process.argv.slice(2));
}
