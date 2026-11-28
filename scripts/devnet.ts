// pnpm devnet:setup | devnet:demo — INQUEST on Solana devnet with YOUR keys.
//   setup  preflight + idempotent SAS credential/schema + gate init_config, .devnet/env
//   demo   local evidence API + pass/tamper/proof on devnet, Explorer links, .devnet/links.md
// Key files are named by ADMIN_KEYPAIR / PUBLISHER_KEYPAIR / CALLER_KEYPAIR; their contents are
// never printed. Every RPC endpoint must report devnet's genesis before anything is sent.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Address, Instruction } from "@solana/kit";
import {
  GATE_PROGRAM_ID,
  SAS_PROGRAM_ID,
  configPda,
  decodeAttestationAccount,
  decodeAttestationData,
  deriveWith,
  fetchReport,
  planSetup,
  reconcile,
  toHex,
  type ReconcileResult,
} from "@inquest/publisher";
import { describeGateError, extractCustomErrorCode } from "@inquest/cli";
import {
  DEVNET_DIR,
  DEVNET_PATHS,
  KEY_ENV,
  MIN_LAMPORTS,
  REPO_ROOT,
  SUGGEST_SOL,
  USAGE,
  UsageError,
  formatSol,
  keyPaths,
  loadRoleKeys,
  parseDevnetArgs,
  type DevnetArgs,
  type Role,
  type RoleKeys,
} from "./devnet/args.js";
import type { Cluster } from "./devnet/cluster.js";
import { WEB_DEVNET_HINT, formatDevnetEnv, portableKeyPath, readDevnetEnv } from "./devnet/env.js";
import { addressUrl, renderLinksMd, txUrl, type LinkedTx } from "./devnet/links.js";
import { RpcPool, TxFailedError, isTransient, poolChainClient, sendAndPoll, sendOk } from "./devnet/rpc.js";
import { decideConfig, decideCredential, decideSchema, type WantConfig } from "./devnet/setup-plan.js";
import { assertEnvValue } from "./local/env-file.js";
import { gateErrorFromIdl, findVerifiedEvent, gateIx, initConfigIx, requireVerifiedWithEnclaveIx, setEnclavePolicyIx } from "./local/gate-ix.js";
import { DEMO_ASSET_ID, PATHS } from "./local/paths.js";
import { GATE_POLICY } from "./local/policy.js";
import { isAlive, portFree, removeIfExists, startBackground, stopGroup, tailFile, waitFor } from "./local/runtime.js";
import { changeAuthorizedSignersIx } from "./local/sas-signers.js";
import { checkUpgradeAuthority, programDataPda } from "./local/upgradeable.js";
import { health, runPack, uploadPack, type RunReport } from "./local/evidence.js";

const LOCAL_HOST = "127.0.0.1";
// Report-producing paths the evidence API's code_hash guard checks (same list as local-up).
const CODE_PATHS = ["evidence-api", "packages/core", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"];

class DemoFailure extends Error {}
const say = (s = "") => process.stdout.write(`${s}\n`);
const step = (s: string) => say(`==> ${s}`);
function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new DemoFailure(msg);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface DevnetState {
  genesis: string;
  credential: string;
  setupTxs: LinkedTx[];
}
function loadState(): DevnetState | undefined {
  try {
    return JSON.parse(readFileSync(DEVNET_PATHS.state, "utf8")) as DevnetState;
  } catch {
    return undefined;
  }
}

class Ctx {
  readonly pool: RpcPool;
  cluster!: Cluster;
  constructor(readonly args: DevnetArgs) {
    this.pool = new RpcPool(args.rpcUrls, { log: say });
  }
  async connect(): Promise<void> {
    step(`cluster guard: ${this.pool.endpoints.join(", ")}`);
    this.cluster = await this.pool.verifyCluster(this.args.allowCluster);
    say(`    genesis ${this.cluster.genesis} (${this.cluster.kind === "devnet" ? "devnet" : "ALLOWED by --allow-cluster"}) on ${this.pool.endpoints.join(", ")}`);
  }
  tx(sig: string): string {
    return txUrl(sig, this.cluster, this.pool.primary);
  }
  addr(a: string): string {
    return addressUrl(a, this.cluster, this.pool.primary);
  }
}

function printKeys(keys: RoleKeys): void {
  for (const role of ["admin", "publisher", "caller"] as const) say(`    ${role.padEnd(9)} ${keys[role].address}`);
}

async function checkBalances(ctx: Ctx, keys: RoleKeys, roles: readonly Role[]): Promise<string[]> {
  const problems: string[] = [];
  for (const role of roles) {
    const bal = await ctx.pool.getBalance(keys[role].address);
    const low = bal < MIN_LAMPORTS[role];
    say(`    ${role.padEnd(9)} ${keys[role].address}  ${formatSol(bal)}${low ? `  <-- FUND THIS WALLET (min ${formatSol(MIN_LAMPORTS[role])})` : ""}`);
    if (low) {
      problems.push(
        `${role} ${keys[role].address} has ${formatSol(bal)}, needs at least ${formatSol(MIN_LAMPORTS[role])} (suggested ${SUGGEST_SOL[role]}): ` +
          (ctx.cluster.kind === "devnet" ? "https://faucet.solana.com" : "airdrop on your cluster"),
      );
    }
  }
  return problems;
}

function deployHint(): string {
  return [
    `gate program ${GATE_PROGRAM_ID} is not deployed (or not executable) on this cluster. Deploy it first:`,
    "  cargo build-sbf --manifest-path programs/gate/Cargo.toml",
    "  solana program deploy target/deploy/inquest_gate.so \\",
    "    --program-id <PATH-TO-inquest_gate program keypair whose pubkey is J2hZ…GtVG> \\",
    "    --keypair <PATH-TO-admin.json> --url devnet",
    "  The --keypair (= ADMIN_KEYPAIR) becomes the upgrade authority, which is the only key init_config accepts;",
    "  keep the program upgradeable (no --final). See docs/devnet.md.",
  ].join("\n");
}

// --- setup -------------------------------------------------------------------------

async function setup(ctx: Ctx): Promise<void> {
  const paths = keyPaths(process.env);
  for (const [role, name] of Object.entries(KEY_ENV)) assertEnvValue(name, paths[role as Role]);
  for (const [i, u] of ctx.args.rpcUrls.entries()) assertEnvValue(i ? "RPC_URL_FALLBACK" : "RPC_URL", u);
  await ctx.connect();
  const keys = await loadRoleKeys(paths);

  step("preflight: programs and balances");
  const problems: string[] = [];
  const gate = await ctx.pool.getAccount(GATE_PROGRAM_ID);
  if (!gate?.executable) problems.push(deployHint());
  else {
    say(`    gate ${GATE_PROGRAM_ID} deployed  ${ctx.addr(GATE_PROGRAM_ID)}`);
    // init_config only accepts the gate's upgrade authority (contract §7); check before sending.
    const config = await configPda();
    if (!(await ctx.pool.getAccount(config))) {
      const pd = await programDataPda(GATE_PROGRAM_ID);
      const authProblems = await checkUpgradeAuthority(gate, await ctx.pool.getAccount(pd), keys.admin.address);
      if (authProblems.length) problems.push(...authProblems);
      else say(`    gate upgrade authority = ADMIN_KEYPAIR ${keys.admin.address} (can init_config)`);
    } else say(`    gate config ${config} exists (init_config not needed)`);
  }
  const sas = await ctx.pool.getAccount(SAS_PROGRAM_ID);
  if (!sas?.executable) problems.push(`SAS program ${SAS_PROGRAM_ID} is not on this cluster`);
  else say(`    SAS  ${SAS_PROGRAM_ID} present`);
  problems.push(...(await checkBalances(ctx, keys, ["admin", "publisher", "caller"])));
  if (problems.length) throw new DemoFailure(`preflight failed:\n  - ${problems.join("\n  - ")}`);

  const prev = loadState();
  const plan = await planSetup(keys.admin.address, keys.publisher.address);
  const sent: LinkedTx[] = [];
  const send = async (label: string, ixs: Instruction[]) => {
    const sig = await sendOk(ctx.pool, ixs, keys.admin);
    sent.push({ label, sig });
    say(`    ${label}: ${ctx.tx(sig)}`);
  };

  step(`SAS credential "inquest" ${plan.credential}`);
  const cred = decideCredential(await ctx.pool.getAccount(plan.credential), { authority: keys.admin.address, publisher: keys.publisher.address });
  if (cred.action === "create") await send("SAS credential `inquest` created", [plan.credentialIx]);
  else if (cred.action === "exists") say(`    exists, matches (skipped)${cred.notes.length ? `; ${cred.notes.join("; ")}` : ""}`);
  else {
    const authorityOk = !cred.problems.some((p) => p.startsWith("authority") || p.startsWith("owned") || p.startsWith("cannot"));
    if (!ctx.args.update || !authorityOk) {
      throw new DemoFailure(`credential ${plan.credential} differs:\n  - ${cred.problems.join("\n  - ")}${authorityOk ? "\n  re-run with --update to set the authorized signers to [publisher]" : ""}`);
    }
    await send("SAS credential signers updated", [
      changeAuthorizedSignersIx({ payer: keys.admin.address, authority: keys.admin.address, credential: plan.credential, signers: [keys.publisher.address] }),
    ]);
  }
  say(`    ${ctx.addr(plan.credential)}`);

  step(`SAS schema "inquest-asset" v1 ${plan.schema}`);
  const schema = decideSchema(await ctx.pool.getAccount(plan.schema), { credential: plan.credential });
  if (schema.action === "create") await send("SAS schema `inquest-asset` v1 created", [plan.schemaIx]);
  else if (schema.action === "exists") say("    exists, matches (skipped)");
  else throw new DemoFailure(`schema ${plan.schema} differs (SAS schemas are immutable):\n  - ${schema.problems.join("\n  - ")}`);
  say(`    ${ctx.addr(plan.schema)}`);

  const config = await configPda();
  const want: WantConfig = {
    admin: keys.admin.address,
    credential: plan.credential,
    schema: plan.schema,
    expectedSigner: keys.publisher.address,
    maxTier: GATE_POLICY.maxTier,
    requiredBitmap: GATE_POLICY.requiredBitmap,
    maxAgeSecs: GATE_POLICY.maxAgeSecs,
  };
  const policyArgs = {
    credential: want.credential,
    schema: want.schema,
    expected_signer: want.expectedSigner,
    max_tier: want.maxTier,
    required_bitmap: want.requiredBitmap,
    max_age_secs: want.maxAgeSecs,
  };
  step(`gate config ${config} (expected_signer = publisher, max_tier ${want.maxTier}, required_bitmap ${want.requiredBitmap}, max_age 90 days)`);
  const cfg = decideConfig(await ctx.pool.getAccount(config), want);
  if (cfg.action === "create") {
    await send("gate `init_config`", [await initConfigIx({ ...want, config })]);
  } else if (cfg.action === "exists") {
    say("    exists, matches (skipped)");
  } else {
    const list = cfg.problems.join("\n  - ");
    if (!cfg.fixable) throw new DemoFailure(`gate config ${config} differs and its admin is not ADMIN_KEYPAIR, so it cannot be updated from here:\n  - ${list}`);
    if (!ctx.args.update) throw new DemoFailure(`gate config ${config} differs:\n  - ${list}\n  re-run \`pnpm devnet:setup --update\` to send update_config${cfg.enclaveOn ? " + set_enclave_policy(0)" : ""}`);
    const ixs = [gateIx("update_config", { admin: keys.admin.address, config }, policyArgs)];
    if (cfg.enclaveOn) ixs.push(setEnclavePolicyIx({ admin: keys.admin.address, config, mode: 0, measurement: new Uint8Array(48) }));
    await send("gate `update_config`", ixs);
  }
  const after = decideConfig(await ctx.pool.getAccount(config), want);
  if (after.action !== "exists") throw new DemoFailure(`gate config ${config} does not match after setup: ${JSON.stringify(after)}`);
  say(`    verified  ${ctx.addr(config)}`);

  mkdirSync(DEVNET_DIR, { recursive: true });
  const fallback = ctx.pool.endpoints[1];
  writeFileSync(
    DEVNET_PATHS.env,
    formatDevnetEnv({
      RPC_URL: ctx.pool.primary,
      ...(fallback ? { RPC_URL_FALLBACK: fallback } : {}),
      CLUSTER_GENESIS: ctx.cluster.genesis,
      SAS_PROGRAM_ID,
      GATE_PROGRAM_ID,
      SAS_CREDENTIAL: plan.credential,
      SAS_SCHEMA: plan.schema,
      GATE_CONFIG: config,
      ADMIN_KEYPAIR: portableKeyPath(paths.admin, REPO_ROOT),
      PUBLISHER_KEYPAIR: portableKeyPath(paths.publisher, REPO_ROOT),
      CALLER_KEYPAIR: portableKeyPath(paths.caller, REPO_ROOT),
    }),
  );
  // Keep the setup transactions of earlier runs (same cluster + credential) for links.md.
  const keep = prev && prev.genesis === ctx.cluster.genesis && prev.credential === plan.credential ? prev.setupTxs : [];
  const state: DevnetState = { genesis: ctx.cluster.genesis, credential: plan.credential, setupTxs: [...keep.filter((t) => !sent.some((s) => s.label === t.label)), ...sent] };
  writeFileSync(DEVNET_PATHS.state, JSON.stringify(state, null, 2) + "\n");
  say(`    wrote ${DEVNET_PATHS.env}`);
  say("");
  say(`devnet setup done (${sent.length ? `${sent.length} transaction(s) sent` : "nothing to do: already set up"}). next: pnpm devnet:demo`);
  say("");
  say(WEB_DEVNET_HINT);
}

// --- demo --------------------------------------------------------------------------

function gitHead(): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}
function gitDirty(): string[] {
  return execFileSync("git", ["status", "--porcelain", "--", ...CODE_PATHS], { cwd: REPO_ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
}

const fmtNav = (minor: bigint | number | string, cur: string) => {
  const m = BigInt(minor);
  const a = m < 0n ? -m : m;
  return `${m < 0n ? "-" : ""}${cur} ${(a / 100n).toLocaleString("en-US")}.${(a % 100n).toString().padStart(2, "0")}`;
};

function runChild(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, out, err }));
  });
}

type GateResult = { ok: true; signature: string; logs: string[] } | { ok: false; signature?: string; code?: number; name?: string; message: string };

class Demo {
  readonly txs: LinkedTx[] = [];
  readonly apiKey = randomBytes(24).toString("hex");
  readonly packSecretKey = randomBytes(32).toString("hex");
  readonly apiUrl: string;
  apiPid: number | undefined;
  codeHash = "";
  credential!: Address;
  schema!: Address;
  config!: Address;
  attestation!: Address;

  constructor(
    readonly ctx: Ctx,
    readonly keys: RoleKeys,
  ) {
    this.apiUrl = `http://${LOCAL_HOST}:${ctx.args.apiPort}`;
  }

  record(label: string, sig: string): void {
    this.txs.push({ label, sig });
    say(`           ${this.ctx.tx(sig)}`);
  }

  async startApi(): Promise<void> {
    this.codeHash = gitHead();
    const dirty = gitDirty();
    if (dirty.length) {
      throw new DemoFailure(
        `report-producing code has uncommitted changes; the evidence API would refuse to start and replay could not match:\n  ${dirty.join("\n  ")}\ncommit first.`,
      );
    }
    if (!(await portFree(this.ctx.args.apiPort))) throw new DemoFailure(`port ${this.ctx.args.apiPort} is in use (pnpm local:down?); pass --api-port`);
    removeIfExists(DEVNET_PATHS.data);
    mkdirSync(DEVNET_PATHS.logs, { recursive: true });
    const log = join(DEVNET_PATHS.logs, "evidence-api.log");
    step(`starting the evidence API on ${this.apiUrl} (fresh API_KEY/PACK_SECRET_KEY in memory)`);
    this.apiPid = startBackground(join(REPO_ROOT, "evidence-api/node_modules/.bin/tsx"), ["src/server.ts"], {
      cwd: join(REPO_ROOT, "evidence-api"),
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        INQUEST_ENV_FILE: "none",
        API_KEY: this.apiKey,
        PACK_SECRET_KEY: this.packSecretKey,
        INQUEST_CODE_HASH: this.codeHash,
        EVIDENCE_API_URL: this.apiUrl,
        HOST: LOCAL_HOST,
        PORT: String(this.ctx.args.apiPort),
        DATA_DIR: DEVNET_PATHS.data,
      },
      logFile: log,
    });
    const pid = this.apiPid;
    try {
      await waitFor("evidence API", async () => (await health(this.apiUrl))?.code_hash === this.codeHash, 60_000, () => isAlive(pid));
    } catch (e) {
      throw new DemoFailure(`${(e as Error).message}\n${tailFile(log)}`);
    }
    say(`    healthy, code_hash ${this.codeHash}`);
  }

  async stopApi(): Promise<void> {
    if (this.apiPid !== undefined) await stopGroup(this.apiPid);
    this.apiPid = undefined;
  }

  async uploadAndRun(variant: string): Promise<{ pack_id: string; report: RunReport }> {
    const up = await uploadPack(this.apiUrl, join(PATHS.packs, variant));
    expect(up.asset_id === DEMO_ASSET_ID, `pack ${variant} is for ${up.asset_id}, expected ${DEMO_ASSET_ID}`);
    say(`  upload   fixtures/packs/${variant} -> ${up.pack_id}`);
    const report = await runPack(this.apiUrl, up.pack_id);
    expect(report.code_hash === this.codeHash, `report code_hash ${report.code_hash} != ${this.codeHash}`);
    say(`  run      overall ${report.overall}, tier ${report.tier}, checks_bitmap ${report.checks_bitmap}, NAV ${fmtNav(report.nav.total_minor, report.nav.currency)}`);
    say(`           evidence_root ${report.evidence_root}`);
    return { pack_id: up.pack_id, report };
  }

  /** Publisher reconcile in-process: report pulled from the API by pack_id with the API key, publisher key signs. */
  async publish(packId: string): Promise<ReconcileResult & { retried: boolean }> {
    const report = await fetchReport(packId, { baseUrl: this.apiUrl, apiKey: this.apiKey });
    const chain = poolChainClient(this.ctx.pool, this.keys.publisher);
    const pctx = { credential: this.credential, schema: this.schema, publisher: this.keys.publisher.address };
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await reconcile(report, pctx, chain);
        say(`  publish  [publisher key] action=${res.action} attestation=${res.attestation}${attempt ? ` (after ${attempt} retr${attempt > 1 ? "ies" : "y"})` : ""}`);
        return { ...res, retried: attempt > 0 };
      } catch (e) {
        if (!isTransient(e) || attempt >= 3) throw e;
        say(`    (publish: ${(e as Error).message}; re-reading the chain and retrying)`);
        await sleep(2_000 * (attempt + 1));
      }
    }
  }

  async attestedRoot(): Promise<string | null> {
    const acc = await this.ctx.pool.getAccount(this.attestation);
    if (!acc || acc.owner !== SAS_PROGRAM_ID) return null;
    return toHex(decodeAttestationData(decodeAttestationAccount(acc.data).data).evidence_root);
  }

  requireIx(): Instruction {
    return requireVerifiedWithEnclaveIx({ assetId: DEMO_ASSET_ID, config: this.config, attestation: this.attestation });
  }

  /** require_verified paid by the caller. With skipPreflight a refusal lands on-chain as a failed tx. */
  async gate(skipPreflight = false): Promise<GateResult> {
    try {
      const r = await sendAndPoll(this.ctx.pool, [this.requireIx()], this.keys.caller, { skipPreflight });
      if (r.err) {
        const code = extractCustomErrorCode(r.err);
        const name = code !== undefined ? gateErrorFromIdl(code) : undefined;
        return { ok: false, signature: r.signature, ...(code !== undefined ? { code } : {}), ...(name ? { name } : {}), message: JSON.stringify(r.err) };
      }
      return { ok: true, signature: r.signature, logs: await this.ctx.pool.transactionLogs(r.signature) };
    } catch (e) {
      const f = describeGateError(e);
      const name = f.error_code !== undefined ? (f.error_name ?? gateErrorFromIdl(f.error_code)) : undefined;
      return { ok: false, ...(f.error_code !== undefined ? { code: f.error_code } : {}), ...(name ? { name } : {}), message: f.message };
    }
  }

  async expectGatePass(report: RunReport, attestation: string, label: string): Promise<void> {
    const g = await this.gate();
    expect(g.ok, `require_verified(${DEMO_ASSET_ID}) failed: ${!g.ok ? `${g.name ?? "?"} (${g.code ?? "?"}) ${g.message}` : ""}`);
    const ev = findVerifiedEvent(g.logs);
    expect(ev, `require_verified succeeded (${g.signature}) but no Verified event was found in its logs`);
    say(`  gate     require_verified(${DEMO_ASSET_ID}) OK (caller pays)  tx=${g.signature}`);
    say(`           Verified event: NAV ${fmtNav(ev.nav_total_minor, ev.nav_currency)}, tier ${ev.tier}, checks_bitmap ${ev.checks_bitmap}`);
    say(`           evidence_root ${ev.evidence_root}  expiry ${new Date(Number(ev.expiry) * 1000).toISOString()}`);
    expect(ev.evidence_root === report.evidence_root, `event evidence_root ${ev.evidence_root} != report ${report.evidence_root}`);
    expect(ev.inputs_hash === report.inputs_hash, "event inputs_hash != report");
    expect(ev.nav_total_minor === BigInt(report.nav.total_minor), "event NAV != report NAV");
    expect(ev.tier === report.tier && ev.checks_bitmap === report.checks_bitmap, "event tier/bitmap != report");
    expect(ev.attestation === attestation, "event attestation != published attestation");
    this.record(label, g.signature);
  }

  // --- steps -------------------------------------------------------------------

  clean?: { pack_id: string; report: RunReport };

  async pass(): Promise<void> {
    say("[pass] clean evidence pack -> PASS -> attestation -> gate lets the caller through");
    const clean = await this.uploadAndRun("clean");
    expect(clean.report.overall === "PASS", `clean pack: expected PASS, got ${clean.report.overall}`);
    expect(clean.report.checks_bitmap === 127, `clean pack: expected checks_bitmap 127, got ${clean.report.checks_bitmap}`);
    const log = await this.publish(clean.pack_id);
    expect(["create", "refresh", "unchanged"].includes(log.action), `PASS publish: expected create/refresh/unchanged, got ${log.action}`);
    expect(log.attestation === this.attestation, `publisher wrote ${log.attestation}, expected ${this.attestation}`);
    if (log.signatures[0]) this.record(`PASS attestation published (${log.action}, publisher)`, log.signatures[0]);
    expect((await this.attestedRoot()) === clean.report.evidence_root, "attested evidence_root != report");
    await this.expectGatePass(clean.report, log.attestation, "`require_verified` OK + `Verified` event (caller)");
    this.clean = clean;
    say("  => PASS: attested on-chain and accepted by the gate");
  }

  async tamper(): Promise<void> {
    say("[tamper] same asset, owner name changed in the appraisal -> FAIL C02 -> attestation revoked -> gate refuses");
    const before = await this.attestedRoot();
    const { pack_id, report } = await this.uploadAndRun("tampered_owner");
    expect(report.overall === "FAIL", `tampered pack: expected FAIL, got ${report.overall}`);
    const c02 = report.checks.find((c) => c.id === "C02");
    expect(c02 && c02.status !== "verified", `tampered pack: expected C02 to fail, got ${c02?.status}`);
    say(`           C02 ${c02.status}: ${c02.detail}`);
    const log = await this.publish(pack_id);
    const want = before ? "revoke" : "noop";
    expect(log.action === want || (log.retried && log.action === "noop"), `FAIL publish: expected ${want}, got ${log.action}`);
    if (log.signatures[0]) this.record("attestation revoked: SAS `CloseAttestation` (publisher)", log.signatures[0]);
    expect((await this.attestedRoot()) === null, "attestation still exists after revoke");
    const g = await this.gate(true);
    expect(!g.ok, `require_verified(${DEMO_ASSET_ID}) unexpectedly succeeded after revoke`);
    expect(g.code === 6000, `require_verified: expected AttestationMissing (6000), got ${g.name ?? "?"} (${g.code ?? "no code"}): ${g.message}`);
    expect(g.signature, "the refused require_verified did not land on-chain (sent with skipPreflight)");
    say(`  gate     require_verified(${DEMO_ASSET_ID}) REFUSED on-chain: ${g.name} (${g.code})  tx=${g.signature}`);
    this.record("`require_verified` refused: `AttestationMissing` (6000), failed tx (caller)", g.signature);
    say("  => FAIL: the attestation is gone and the same call now fails");
  }

  async proof(): Promise<void> {
    say("[proof] re-publish PASS, then prove one record (C:C02) against the evidence_root read from the attestation");
    const clean = this.clean;
    expect(clean, "proof needs the clean pack from the pass step");
    const log = await this.publish(clean.pack_id);
    expect(["create", "refresh", "unchanged"].includes(log.action), `re-publish: expected create/refresh/unchanged, got ${log.action}`);
    if (log.signatures[0]) this.record(`PASS attestation re-published (${log.action}, publisher)`, log.signatures[0]);
    expect((await this.attestedRoot()) === clean.report.evidence_root, "re-published attestation has the wrong evidence_root");

    const args = ["cli/bin/inquest-cli.mjs", "proof", "--pack", clean.pack_id, "--record", "C:C02", "--asset", DEMO_ASSET_ID, "--rpc", this.ctx.pool.primary];
    const env: NodeJS.ProcessEnv = {
      ...Object.fromEntries(["PATH", "HOME", "TMPDIR", "TERM"].filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
      EVIDENCE_API_URL: this.apiUrl,
      API_KEY: this.apiKey,
      SAS_CREDENTIAL: this.credential,
      SAS_SCHEMA: this.schema,
      GATE_PROGRAM_ID,
      RPC_URL: this.ctx.pool.primary,
    };
    say(`  $ inquest-cli ${args.slice(1).join(" ")}`);
    let r = await runChild(process.execPath, args, env);
    for (let i = 1; i <= 3 && r.code === 2 && /429|Too Many|fetch failed|5\d\d|ECONNRESET|timeout/i.test(r.out + r.err); i++) {
      say(`    (proof: transient RPC error; retry ${i}/3)`);
      await sleep(2_000 * i);
      r = await runChild(process.execPath, args, env);
    }
    const line = r.out.trim().split("\n").at(-1) ?? "";
    say(`  ${line}`);
    expect(r.code === 0, `inquest-cli proof exited ${r.code}${r.err ? `: ${r.err.trim()}` : ""}`);
    const j = JSON.parse(line) as { verified?: boolean; expected_root?: string; root_source?: string };
    expect(j.verified === true && j.root_source === "attestation", "proof not verified against the attestation");
    expect(j.expected_root === clean.report.evidence_root, "proof checked against an unexpected root");
    say("  => PROOF: the record's Merkle path reaches the attested evidence_root");
  }

  async final(): Promise<void> {
    say("[end state] live PASS attestation; the gate accepts it");
    const clean = this.clean;
    expect(clean, "final needs the clean pack");
    await this.expectGatePass(clean.report, this.attestation, "`require_verified` OK on the live attestation (end state)");
    say(`  attestation ${this.ctx.addr(this.attestation)}`);
  }
}

async function demo(ctx: Ctx, fileEnv: Record<string, string>): Promise<void> {
  const paths = keyPaths(process.env, fileEnv);
  await ctx.connect();
  if (fileEnv.CLUSTER_GENESIS !== ctx.cluster.genesis) {
    throw new DemoFailure(`.devnet/env was written for genesis ${fileEnv.CLUSTER_GENESIS}, but the RPC is on ${ctx.cluster.genesis}; re-run pnpm devnet:setup`);
  }
  const keys = await loadRoleKeys(paths);
  printKeys(keys);
  const d = new Demo(ctx, keys);
  const plan = await planSetup(keys.admin.address, keys.publisher.address);
  d.credential = plan.credential;
  d.schema = plan.schema;
  d.config = await configPda();
  expect(fileEnv.SAS_CREDENTIAL === d.credential && fileEnv.SAS_SCHEMA === d.schema, ".devnet/env credential/schema do not match ADMIN_KEYPAIR; re-run pnpm devnet:setup");
  d.attestation = (await deriveWith(DEMO_ASSET_ID, d.credential, d.schema)).attestation;

  step("preflight: setup state and balances");
  const want: WantConfig = {
    admin: keys.admin.address,
    credential: d.credential,
    schema: d.schema,
    expectedSigner: keys.publisher.address,
    maxTier: GATE_POLICY.maxTier,
    requiredBitmap: GATE_POLICY.requiredBitmap,
    maxAgeSecs: GATE_POLICY.maxAgeSecs,
  };
  const cfg = decideConfig(await ctx.pool.getAccount(d.config), want);
  expect(cfg.action === "exists", `gate config is not set up for these keys (${cfg.action}${cfg.action === "differs" ? `: ${cfg.problems.join("; ")}` : ""}); run pnpm devnet:setup`);
  say(`    gate config ${d.config} matches`);
  const low = await checkBalances(ctx, keys, ["publisher", "caller"]);
  if (low.length) throw new DemoFailure(`fund these wallets first:\n  - ${low.join("\n  - ")}`);

  const onSignal = () => {
    void d.stopApi().finally(() => process.exit(130));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    await d.startApi();
    say("");
    await d.pass();
    say("");
    await d.tamper();
    say("");
    await d.proof();
    say("");
    await d.final();
  } finally {
    await d.stopApi();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }

  const state = loadState();
  const md = renderLinksMd({
    cluster: ctx.cluster,
    rpcUrl: ctx.pool.primary,
    generatedAt: new Date().toISOString(),
    codeHash: d.codeHash,
    assetId: DEMO_ASSET_ID,
    addresses: {
      gate: GATE_PROGRAM_ID,
      sas: SAS_PROGRAM_ID,
      credential: d.credential,
      schema: d.schema,
      config: d.config,
      attestation: d.attestation,
      admin: keys.admin.address,
      publisher: keys.publisher.address,
    },
    setupTxs: state && state.genesis === ctx.cluster.genesis && state.credential === d.credential ? state.setupTxs : [],
    demoTxs: d.txs,
  });
  mkdirSync(DEVNET_DIR, { recursive: true });
  writeFileSync(DEVNET_PATHS.links, md);
  say("");
  say(`ALL GOOD: pass, tamper, proof, end state. README section written to ${DEVNET_PATHS.links}:`);
  say("");
  say(md);
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  // demo: RPC settings fall back to what setup recorded in .devnet/env.
  const wantsDemo = argv.includes("demo") && !argv.includes("-h") && !argv.includes("--help");
  const fileEnv = wantsDemo ? readDevnetEnv(DEVNET_PATHS.env) : {};
  const env = {
    RPC_URL: process.env.RPC_URL?.trim() || fileEnv.RPC_URL,
    RPC_URL_FALLBACK: process.env.RPC_URL_FALLBACK?.trim() || fileEnv.RPC_URL_FALLBACK,
  };
  const args = parseDevnetArgs(argv, env);
  if ("help" in args) {
    say(USAGE);
    return 0;
  }
  const ctx = new Ctx(args);
  say(`INQUEST devnet ${args.command}`);
  if (args.command === "setup") await setup(ctx);
  else await demo(ctx, fileEnv);
  return 0;
}

try {
  process.exitCode = await main();
} catch (e) {
  const name = process.argv.includes("demo") ? "devnet:demo" : "devnet:setup";
  if (e instanceof UsageError) process.stderr.write(`${name}: ${e.message}\n\n${USAGE}\n`);
  else if (e instanceof TxFailedError) process.stderr.write(`\n${name} FAILED: ${e.message}\n`);
  else process.stderr.write(`\n${name} FAILED: ${(e as Error).message}\n`);
  process.exitCode = 1;
}

