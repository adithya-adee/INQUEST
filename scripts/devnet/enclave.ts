// Enclave mode on devnet (pure; unit-tested): the gate in enclave_mode 1 with the
// local enclave's key as the only accepted attestation signer.
//
//   verify   the enclave's /attestation against the configured trust roots (same verifier as
//            verify-enclave); locally that root is the INQUEST dev root, not Intel
//   diagnose what changed since the last registration (appkeys -> pubkey, dev PKI -> root
//            fingerprint, code -> code_hash / measurement)
//   plan     SAS signers [publisher, enclave], revoke stale EnclaveRecords, register_enclave,
//            update_config(expected_signer = enclave), set_enclave_policy(1, measurement)
// and the way back (publisher mode: update_config(expected_signer = publisher) + set_enclave_policy(0)).
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { getAddressDecoder, type Address, type Instruction } from "@solana/kit";
import { GATE_PROGRAM_ID, Reader, toHex } from "@inquest/publisher";
import { decodeCredential, type ExistingAccount, type WantConfig } from "./setup-plan.js";
import { enclavePda, gateIx, initConfigIx, registerEnclaveIx, revokeEnclaveIx, setEnclavePolicyIx } from "../local/gate-ix.js";
import { changeAuthorizedSignersIx } from "../local/sas-signers.js";
import { formatEnvFile, parseEnvFile, type EnvMap } from "../local/env-file.js";

const addrDec = getAddressDecoder();

/** The enclave signer the PUBLIC upstream simulator app keys yield (enclave/src/appkeys.ts). Never register it on devnet. */
export const PUBLIC_SIMULATOR_PUBKEY = "3uo1GCPb2HByVuVaW6jmx6z4cc6woKNG8MeNm3SK9g7B";
/** Name of the local dev root (enclave/src/dev-qe/pki.ts DEV_ROOT_NAME.cn). */
export const DEV_ROOT_CN = "INQUEST local dev root";

export const ENCLAVE_TTL_SECS = 30n * 86_400n;
/** Re-register when the record expires within this window. */
export const ENCLAVE_RENEW_SECS = 7n * 86_400n;
export const MIN_ENCLAVE_LAMPORTS = 20_000_000n;
export const SUGGEST_ENCLAVE_SOL = "0.1";

// --- EnclaveRecord (contract §15) --------------------------------------------------------

export const ENCLAVE_RECORD_LEN = 139;

export interface EnclaveRecordFields {
  version: number;
  pubkey: Address;
  platform: number;
  measurement: string; // hex, 48 B
  docHash: string; // hex, 32 B
  registeredAt: bigint;
  expiresAt: bigint;
}

export function decodeEnclaveRecord(data: Uint8Array): EnclaveRecordFields {
  if (data.length !== ENCLAVE_RECORD_LEN) throw new Error(`EnclaveRecord is ${data.length} bytes, expected ${ENCLAVE_RECORD_LEN}`);
  const r = new Reader(data);
  r.bytes(8);
  const version = r.u8();
  r.u8(); // bump
  return {
    version,
    pubkey: addrDec.decode(r.bytes(32)),
    platform: r.u8(),
    measurement: toHex(r.bytes(48)),
    docHash: toHex(r.bytes(32)),
    registeredAt: r.i64(),
    expiresAt: r.i64(),
  };
}

/** A record account as read from the chain: null = missing, otherwise decoded (or why not). */
export function readEnclaveRecord(acc: ExistingAccount | null, gate: Address = GATE_PROGRAM_ID): EnclaveRecordFields | null | { invalid: string } {
  if (!acc) return null;
  if (acc.owner !== gate) return { invalid: `owned by ${acc.owner}, not the gate` };
  try {
    return decodeEnclaveRecord(acc.data);
  } catch (e) {
    return { invalid: (e as Error).message };
  }
}

// --- the enclave as it runs now, and as it was registered --------------------------------

export interface CurrentEnclave {
  pubkey: Address;
  platform: number;
  measurement: string;
  docHash: string;
  codeHash: string;
  /** sha256:… of the trust root the quote chain verified against. */
  trustRootFingerprint: string;
  trustRootName: string;
}

/** Non-secret facts recorded at the last enclave registration (.devnet/env, .devnet/state.json). */
export interface RecordedEnclave {
  pubkey?: string | undefined;
  measurement?: string | undefined;
  codeHash?: string | undefined;
  trustRootFingerprint?: string | undefined;
  trustRootName?: string | undefined;
}

export function isDevRoot(name: string): boolean {
  return name.includes(DEV_ROOT_CN);
}

/** "local dev root, not Intel" etc.: what the verified trust root means. */
export function describeTrustRoot(name: string, fingerprint: string): string {
  return isDevRoot(name)
    ? `${name} (${fingerprint}): local dev root, not Intel. The quote is re-signed by the local Quoting Service; this proves the flow, not hardware.`
    : `${name} (${fingerprint})`;
}

/** What changed between the recorded registration and the running enclave, each with its likely cause. */
export function diagnoseEnclave(rec: RecordedEnclave, cur: CurrentEnclave): string[] {
  const out: string[] = [];
  if (rec.pubkey && rec.pubkey !== cur.pubkey) {
    out.push(
      `enclave pubkey changed: registered ${rec.pubkey}, running ${cur.pubkey}. The key comes from the simulator's appkeys.json: ` +
        "the simulator was started with a different ENCLAVE_APPKEYS file (or without one: the public upstream keys). " +
        "Restart it with your original file (enclave/scripts/simulator.sh start --devnet), or, if that file is lost, re-run with --rotate to register the new key and revoke the old one",
    );
  }
  if (rec.trustRootFingerprint && rec.trustRootFingerprint !== cur.trustRootFingerprint) {
    out.push(
      `quote trust root changed: registered under ${rec.trustRootFingerprint}, now ${cur.trustRootFingerprint}. ` +
        "The Quoting Service's dev PKI was regenerated: start the simulator with the same ENCLAVE_DEV_PKI_DIR as before, or re-run with --rotate",
    );
  }
  if (rec.codeHash && rec.codeHash !== cur.codeHash) {
    out.push(
      `code_hash changed: registered ${rec.codeHash}, the enclave now reports ${cur.codeHash} (INQUEST_CODE_HASH / HEAD moved). ` +
        "Check out the registered commit and restart the enclave, or re-run with --rotate to re-register the quote for this code",
    );
  }
  if (rec.measurement && rec.measurement !== cur.measurement) {
    out.push(
      `measurement (RTMR3) changed: registered ${rec.measurement.slice(0, 16)}…, now ${cur.measurement.slice(0, 16)}… ` +
        "(another app image / compose, or another simulator build); re-run with --rotate to re-register and move the gate policy",
    );
  }
  return out;
}

// --- plan ----------------------------------------------------------------------------------

export type EnclaveStep =
  | { kind: "signers"; signers: Address[]; removed: Address[]; added: Address[] }
  | { kind: "revoke"; pubkey: Address; reason: string }
  | { kind: "register"; reason: string }
  | { kind: "config"; reason: string }
  | { kind: "policy"; mode: 0 | 1; reason: string };

export interface EnclavePlanInput {
  current: CurrentEnclave;
  publisher: Address;
  /** Credential authorized signers now (null: the credential is created by this run with [publisher]). */
  credentialSigners: Address[] | null;
  /** The current key's record (null = none). */
  record: EnclaveRecordFields | null | { invalid: string };
  /** Records of other keys that are authorized signers now or were registered before (stale candidates). */
  staleRecords: { pubkey: Address; record: EnclaveRecordFields | null | { invalid: string } }[];
  /** decideConfig(..., want with expected_signer = enclave and enclave.measurement) */
  config: { action: "create" } | { action: "exists" } | { action: "differs"; fixable: boolean; fieldsDiffer: boolean; policyDiffers: boolean; problems: string[] };
  recorded: RecordedEnclave;
  now: bigint;
  rotate: boolean;
  allowPublicKey: boolean;
}

export interface EnclavePlan {
  steps: EnclaveStep[];
  notes: string[];
  /** Non-empty: stop before sending anything. */
  blockers: string[];
}

/**
 * Checks that need only the running enclave and what was recorded: run before the balance
 * preflight, so nobody funds a public or unexpected key.
 */
export function identityBlockers(
  i: Pick<EnclavePlanInput, "current" | "publisher" | "recorded" | "rotate" | "allowPublicKey">,
): { blockers: string[]; notes: string[]; changes: string[] } {
  const blockers: string[] = [];
  const notes: string[] = [];
  const cur = i.current;
  if (cur.pubkey === PUBLIC_SIMULATOR_PUBKEY && !i.allowPublicKey) {
    blockers.push(
      `the enclave runs with the PUBLIC upstream simulator app keys (signer ${PUBLIC_SIMULATOR_PUBKEY}): anyone can derive its private key. ` +
        "Generate private ones once (pnpm enclave:appkeys --out <path outside the repo>) and start the simulator with ENCLAVE_APPKEYS=<path> enclave/scripts/simulator.sh start --devnet",
    );
  }
  if (cur.pubkey === i.publisher) blockers.push("the enclave key equals PUBLISHER_KEYPAIR; they must differ");
  const changes = diagnoseEnclave(i.recorded, cur);
  if (changes.length && !i.rotate) {
    blockers.push(`the running enclave differs from the one registered last time:\n    * ${changes.join("\n    * ")}`);
  } else if (changes.length) notes.push(...changes.map((c) => `--rotate: ${c.split(":")[0]}`));
  return { blockers, notes, changes };
}

export function planEnclaveSetup(i: EnclavePlanInput): EnclavePlan {
  const steps: EnclaveStep[] = [];
  const notes: string[] = [];
  const blockers: string[] = [];
  const cur = i.current;

  const id = identityBlockers(i);
  blockers.push(...id.blockers);
  notes.push(...id.notes);
  const changes = id.changes;

  // SAS credential: exactly [publisher, enclave]. Order-insensitive; stale enclave keys are dropped.
  const want: Address[] = [i.publisher, cur.pubkey];
  const have = i.credentialSigners ?? [i.publisher];
  const same = have.length === want.length && want.every((s) => have.includes(s));
  if (!same) {
    steps.push({
      kind: "signers",
      signers: want,
      added: want.filter((s) => !have.includes(s)),
      removed: have.filter((s) => !want.includes(s)),
    });
  }

  // Stale records: other keys that were registered (a rotated or lost enclave key).
  for (const s of i.staleRecords) {
    if (s.pubkey === cur.pubkey || s.pubkey === i.publisher || s.record === null) continue;
    if (!i.rotate) {
      blockers.push(`another enclave key ${s.pubkey} is still registered; re-run with --rotate to revoke it`);
      continue;
    }
    steps.push({ kind: "revoke", pubkey: s.pubkey, reason: "stale enclave key (replaced)" });
  }

  // This key's record.
  const rec = i.record;
  if (rec === null) {
    steps.push({ kind: "register", reason: "no EnclaveRecord for this key yet" });
  } else if ("invalid" in rec) {
    blockers.push(`the EnclaveRecord for ${cur.pubkey} cannot be read: ${rec.invalid}`);
  } else {
    const why: string[] = [];
    if (rec.measurement !== cur.measurement) why.push("measurement changed");
    if (rec.platform !== cur.platform) why.push(`platform ${rec.platform} -> ${cur.platform}`);
    if (rec.expiresAt - i.now < ENCLAVE_RENEW_SECS) why.push(rec.expiresAt <= i.now ? "expired" : "expires within 7 days");
    if (i.rotate && changes.length) why.push("--rotate");
    if (why.length) {
      // register_enclave fails on an existing record ("already in use"): revoke, then register.
      steps.push({ kind: "revoke", pubkey: cur.pubkey, reason: why.join(", ") });
      steps.push({ kind: "register", reason: why.join(", ") });
    } else {
      notes.push(`EnclaveRecord exists with this measurement, expires ${new Date(Number(rec.expiresAt) * 1000).toISOString()} (skipped)`);
      if (rec.docHash !== cur.docHash) {
        notes.push("registered doc_hash is an earlier quote of the same enclave (the local Quoting Service re-signs on every start); not re-registered");
      }
    }
  }

  // Config: expected_signer = enclave (update_config), mode 1 + measurement (set_enclave_policy).
  if (i.config.action === "create") steps.push({ kind: "config", reason: "init_config with expected_signer = enclave" });
  else if (i.config.action === "differs") {
    if (!i.config.fixable) blockers.push(`gate config differs and its admin is not ADMIN_KEYPAIR:\n    * ${i.config.problems.join("\n    * ")}`);
    else {
      if (i.config.fieldsDiffer) steps.push({ kind: "config", reason: i.config.problems.filter((p) => !p.startsWith("enclave_")).join("; ") });
      if (i.config.policyDiffers) steps.push({ kind: "policy", mode: 1, reason: i.config.problems.filter((p) => p.startsWith("enclave_")).join("; ") });
    }
  }
  if (i.config.action === "create") steps.push({ kind: "policy", mode: 1, reason: "enclave_mode 1 with the enclave's measurement" });
  return { steps, notes, blockers };
}

/** The other keys whose records may be stale: current authorized signers and the last recorded key. */
export function staleCandidates(credentialSigners: Address[] | null, recorded: RecordedEnclave, publisher: Address, current: Address): Address[] {
  const set = new Set<string>([...(credentialSigners ?? []), ...(recorded.pubkey ? [recorded.pubkey] : [])]);
  set.delete(publisher);
  set.delete(current);
  return [...set] as Address[];
}

export function credentialSigners(acc: ExistingAccount | null): Address[] | null {
  if (!acc) return null;
  return decodeCredential(acc.data).signers;
}

// --- funding ---------------------------------------------------------------------------------

/** STOP message when the enclave key cannot pay attestation rent + fees. No airdrop on devnet (rate limited). */
export function enclaveFundingProblem(pubkey: string, lamports: bigint, devnet: boolean): string | null {
  if (lamports >= MIN_ENCLAVE_LAMPORTS) return null;
  const sol = (Number(lamports) / 1e9).toFixed(4);
  return [
    `enclave key ${pubkey} has ${sol} SOL; it pays attestation rent and fees on every publish (min ${Number(MIN_ENCLAVE_LAMPORTS) / 1e9} SOL). Fund it:`,
    `  solana transfer ${pubkey} ${SUGGEST_ENCLAVE_SOL} --from <FUNDER_KEYPAIR> --allow-unfunded-recipient --url ${devnet ? "devnet" : "<your RPC URL>"}`,
    `  (or https://faucet.solana.com for ${pubkey}), then re-run.`,
  ].join("\n");
}

// --- .devnet/enclave-secrets: the enclave's two secrets ------------------------------------------

/** ENCLAVE_PUBLISH_TOKEN (bearer for POST /publish) and API_KEY (x-api-key for /report, /proof). 0600, git-ignored. */
export const ENCLAVE_SECRET_KEYS = ["ENCLAVE_PUBLISH_TOKEN", "API_KEY"] as const;

/** Read .devnet/enclave-secrets, creating it (random values, mode 0600) when missing or incomplete. */
export function ensureEnclaveSecrets(path: string, rnd: (n: number) => Buffer = randomBytes): { env: EnvMap; created: boolean } {
  let env: EnvMap = {};
  try {
    env = parseEnvFile(readFileSync(path, "utf8"));
  } catch (e) {
    if ((e as { code?: string }).code !== "ENOENT") throw e;
  }
  const missing = ENCLAVE_SECRET_KEYS.filter((k) => !env[k] || env[k]!.length < 16);
  if (!missing.length) return { env, created: false };
  const next: EnvMap = { ...env };
  for (const k of missing) next[k] = rnd(24).toString("hex");
  writeFileSync(path, formatEnvFile(next, "INQUEST devnet enclave secrets (pnpm devnet:enclave / devnet:setup). Keep private; never commit."), { mode: 0o600 });
  return { env: next, created: true };
}

/** Errors from the enclave's /publish worth retrying (RPC throttling, expired blockhash, timeouts); program errors are not. */
export const TRANSIENT_PUBLISH_RE = /429|Too Many|fetch failed|ECONNRESET|timed out|timeout|blockhash|\b5\d\d\b|unreachable/i;

/** POST /publish probe result -> what the demo should say. */
export function publishProbeProblem(status: number): string | null {
  if (status === 400) return null; // token accepted, empty body refused: /publish is live
  if (status === 503) return "the enclave has no ENCLAVE_PUBLISH_TOKEN: restart it with pnpm devnet:enclave (it loads .devnet/env + .devnet/enclave-secrets)";
  if (status === 401) return "the enclave was started with another ENCLAVE_PUBLISH_TOKEN than .devnet/enclave-secrets: restart it with pnpm devnet:enclave";
  return `unexpected POST /publish probe status ${status}`;
}

// --- pnpm devnet:enclave: the enclave's environment ------------------------------------------

const DEFAULT_SIMULATOR = "http://127.0.0.1:8090";
const PASS_THROUGH = ["ENCLAVE_QE_URL", "ENCLAVE_PORT", "ENCLAVE_HOST", "RPC_WS_URL", "TMPDIR", "TERM"] as const;

/** The enclave's environment: .devnet/env + .devnet/enclave-secrets + a few shell overrides (pure). */
export function enclaveEnv(
  file: Record<string, string>,
  secrets: Record<string, string>,
  shell: Record<string, string | undefined>,
  codeHash: string,
  dataDir: string,
): Record<string, string> {
  const out: Record<string, string> = {
    PATH: shell.PATH ?? "",
    HOME: shell.HOME ?? "",
    RPC_URL: file.RPC_URL!,
    SAS_CREDENTIAL: file.SAS_CREDENTIAL!,
    SAS_SCHEMA: file.SAS_SCHEMA!,
    GATE_PROGRAM_ID: file.GATE_PROGRAM_ID!,
    ENCLAVE_PUBLISH_TOKEN: secrets.ENCLAVE_PUBLISH_TOKEN!,
    API_KEY: secrets.API_KEY!,
    ENCLAVE_DATA_DIR: file.ENCLAVE_DATA_DIR || dataDir,
    INQUEST_CODE_HASH: codeHash,
    DSTACK_SIMULATOR_ENDPOINT: shell.DSTACK_SIMULATOR_ENDPOINT?.trim() || DEFAULT_SIMULATOR,
  };
  for (const k of PASS_THROUGH) {
    const v = shell[k]?.trim();
    if (v) out[k] = v;
  }
  return out;
}


// --- plan -> instructions ----------------------------------------------------------------------

export interface EnclaveTxs {
  /** SAS ChangeAuthorizedSigners (its own transaction; harmless on its own). */
  signers?: Instruction;
  /** One atomic gate transaction: the switch to (or refresh of) enclave mode. */
  gate: Instruction[];
  labels: string[];
  /** Human-readable lines, one per instruction. */
  lines: string[];
}

export async function enclaveSetupTxs(
  plan: EnclavePlan,
  p: {
    admin: Address;
    config: Address;
    credential: Address;
    configExists: boolean;
    want: WantConfig;
    current: CurrentEnclave;
    measurement: Uint8Array;
    docHash: Uint8Array;
    now: bigint;
    gate?: Address;
  },
): Promise<EnclaveTxs> {
  const g = p.gate ? { gate: p.gate } : {};
  const out: EnclaveTxs = { gate: [], labels: [], lines: [] };
  const init: Instruction[] = [];
  const revokes: Instruction[] = [];
  const register: Instruction[] = [];
  const update: Instruction[] = [];
  const policy: Instruction[] = [];
  for (const s of plan.steps) {
    if (s.kind === "signers") {
      out.signers = changeAuthorizedSignersIx({ payer: p.admin, authority: p.admin, credential: p.credential, signers: s.signers });
      out.lines.push(`SAS authorized signers -> [publisher, enclave]${s.removed.length ? ` (removing ${s.removed.join(", ")})` : ""}`);
    } else if (s.kind === "revoke") {
      revokes.push(revokeEnclaveIx({ admin: p.admin, config: p.config, enclave: await enclavePda(s.pubkey, p.gate), pubkey: s.pubkey, ...g }));
      out.labels.push(s.pubkey === p.current.pubkey ? "`revoke_enclave` (re-register)" : "`revoke_enclave` (stale key)");
      out.lines.push(`revoke_enclave ${s.pubkey} (${s.reason})`);
    } else if (s.kind === "register") {
      register.push(
        registerEnclaveIx({
          admin: p.admin,
          config: p.config,
          enclave: await enclavePda(p.current.pubkey, p.gate),
          pubkey: p.current.pubkey,
          platform: p.current.platform,
          measurement: p.measurement,
          docHash: p.docHash,
          expiresAt: p.now + ENCLAVE_TTL_SECS,
          ...g,
        }),
      );
      out.labels.push("`register_enclave`");
      out.lines.push(`register_enclave (${s.reason}), expires in 30 days`);
    } else if (s.kind === "config") {
      const args = {
        credential: p.want.credential,
        schema: p.want.schema,
        expected_signer: p.want.expectedSigner,
        max_tier: p.want.maxTier,
        required_bitmap: p.want.requiredBitmap,
        max_age_secs: p.want.maxAgeSecs,
      };
      if (p.configExists) update.push(gateIx("update_config", { admin: p.admin, config: p.config }, args, g));
      else init.push(await initConfigIx({ ...p.want, config: p.config, ...g }));
      out.labels.push(`\`${p.configExists ? "update_config" : "init_config"}\` (expected_signer = enclave)`);
      out.lines.push(`${p.configExists ? "update_config" : "init_config"}: ${s.reason}`);
    } else {
      policy.push(setEnclavePolicyIx({ admin: p.admin, config: p.config, mode: s.mode, measurement: s.mode === 1 ? p.measurement : new Uint8Array(48), ...g }));
      out.labels.push(`\`set_enclave_policy(${s.mode})\``);
      out.lines.push(`set_enclave_policy(${s.mode}, measurement) (${s.reason})`);
    }
  }
  // register_enclave reads the Config, so init_config goes first; a re-registration closes the
  // record before re-creating it at the same PDA; the policy flips last, in the same transaction.
  out.gate = [...init, ...revokes, ...register, ...update, ...policy];
  return out;
}
