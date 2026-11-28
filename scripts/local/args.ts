// Argument parsing for local-up / local-demo (pure; unit-tested).
import { parseArgs } from "node:util";
import { DEFAULT_API_PORT } from "./paths.js";

export const DEMO_STEPS = ["pass", "tamper", "proof", "replay"] as const;
export type DemoStep = (typeof DEMO_STEPS)[number];

export const DEMO_USAGE = `usage: pnpm local:demo [pass|tamper|proof|replay|all]   (default: all)
  pass    upload clean pack -> run -> publish -> require_verified succeeds (Verified event)
  tamper  upload tampered-owner pack -> run (FAIL C02) -> publish revokes -> AttestationMissing (6000)
  proof   inquest-cli proof for C:C02 against the attested evidence_root (re-publishes PASS if needed)
  replay  pnpm inquest replay --source devnet against the local validator (re-publishes PASS if needed)
  all     pass, tamper, proof, replay in that order
Signer: local publisher key, or the enclave service when ENCLAVE_URL is set.`;

export const UP_USAGE = `usage: pnpm local:up [--api-port <port>] [--enclave-url <url>]
  Starts solana-test-validator (SAS + gate preloaded) and the evidence API on 127.0.0.1,
  creates ephemeral keys, SAS credential + schema and the gate config, and writes .localnet/env.
  --enclave-url (or ENCLAVE_URL) switches the attestation signer to the enclave service.`;

export class UsageError extends Error {}

export function parseDemoArgs(argv: readonly string[]): { steps: DemoStep[] } | { help: true } {
  const args = argv.filter((a) => a !== "--");
  if (args.includes("-h") || args.includes("--help")) return { help: true };
  if (args.length > 1) throw new UsageError(`expected at most one step, got ${args.join(" ")}`);
  const step = args[0] ?? "all";
  if (step === "all") return { steps: [...DEMO_STEPS] };
  if ((DEMO_STEPS as readonly string[]).includes(step)) return { steps: [step as DemoStep] };
  throw new UsageError(`unknown step ${JSON.stringify(step)}`);
}

export interface UpArgs {
  apiPort: number;
  enclaveUrl?: string;
}

export function parseUpArgs(argv: readonly string[], env: Record<string, string | undefined> = {}): UpArgs | { help: true } {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv.filter((a) => a !== "--"),
      strict: true,
      allowPositionals: false,
      options: {
        "api-port": { type: "string" },
        "enclave-url": { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  if (values.help) return { help: true };
  const portRaw = values["api-port"] ?? env.LOCAL_API_PORT ?? String(DEFAULT_API_PORT);
  const apiPort = Number(portRaw);
  if (!/^\d+$/.test(portRaw) || apiPort < 1 || apiPort > 65535) throw new UsageError(`invalid --api-port ${portRaw}`);
  if (apiPort === 8899 || apiPort === 8900) throw new UsageError(`--api-port ${apiPort} collides with the validator RPC`);
  const enclaveUrl = values["enclave-url"] ?? env.ENCLAVE_URL?.trim();
  if (enclaveUrl) {
    let u: URL;
    try {
      u = new URL(enclaveUrl);
    } catch {
      throw new UsageError(`invalid enclave URL ${enclaveUrl}`);
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new UsageError(`unsupported enclave URL ${enclaveUrl}`);
  }
  return { apiPort, ...(enclaveUrl ? { enclaveUrl } : {}) };
}
