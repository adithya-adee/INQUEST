// pnpm devnet:setup | devnet:demo — INQUEST on Solana devnet with YOUR keys.
//   setup  preflight + idempotent SAS credential/schema + gate init_config, .devnet/env
//          --enclave-url: enclave mode 1 (verify quote, SAS signers, register_enclave, policy)
//          --publisher-mode: back to the publisher key (enclave mode 0)
//   demo   pass/tamper/proof on devnet, Explorer links, .devnet/links.md. Publisher mode runs a
//          local evidence API; enclave mode sends packs, runs and publishes to the local enclave.
// Key files are named by ADMIN_KEYPAIR / PUBLISHER_KEYPAIR / CALLER_KEYPAIR; their contents are
// never printed. Every RPC endpoint must report devnet's genesis before anything is sent.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { address, type Address, type Instruction } from "@solana/kit";
import {
  GATE_PROGRAM_ID,
  SAS_PROGRAM_ID,
  configPda,
  decodeAttestationAccount,
  decodeAttestationData,
  deriveWith,
  fetchReport,
  fromHex,
  planSetup,
  reconcile,
  toHex,
  type ReconcileResult,
} from "@inquest/publisher";
import { describeGateError, extractCustomErrorCode } from "@inquest/cli";
import { trustRootsFromPaths, verifyAttestation } from "@inquest/enclave/verify";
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
import {
  credentialSigners,
  describeTrustRoot,
  diagnoseEnclave,
  identityBlockers,
  enclaveFundingProblem,
  enclaveSetupTxs,
  ensureEnclaveSecrets,
  isDevRoot,
  planEnclaveSetup,
  TRANSIENT_PUBLISH_RE,
  publishProbeProblem,
  readEnclaveRecord,
  staleCandidates,
  type CurrentEnclave,
  type EnclaveRecordFields,
  type RecordedEnclave,
} from "./devnet/enclave.js";
import { WEB_DEVNET_ENCLAVE_HINT, WEB_DEVNET_HINT, formatDevnetEnv, isEnclaveEnv, portableKeyPath, readDevnetEnv } from "./devnet/env.js";
import { addressUrl, renderLinksMd, txUrl, type LinkedTx, type LinksSigner } from "./devnet/links.js";
import { RpcPool, TxFailedError, isTransient, poolChainClient, sendAndPoll, sendOk } from "./devnet/rpc.js";
import { decideConfig, decideCredential, decideSchema, type WantConfig } from "./devnet/setup-plan.js";
import { assertEnvValue, parseEnvFile, type EnvMap } from "./local/env-file.js";
import {
  enclavePda,
  findVerifiedEvent,
  gateErrorFromIdl,
  gateIx,
  initConfigIx,
  requireVerifiedWithEnclaveIx,
  setEnclavePolicyIx,
} from "./local/gate-ix.js";
import { DEMO_ASSET_ID, PATHS } from "./local/paths.js";
import { GATE_POLICY } from "./local/policy.js";
import { isAlive, portFree, removeIfExists, startBackground, stopGroup, tailFile, waitFor } from "./local/runtime.js";
import { changeAuthorizedSignersIx } from "./local/sas-signers.js";
import { EnclaveSigner, enclaveHealthy, enclaveUrl, fetchEnclaveAttestation } from "./local/signer.js";
import { codePathsFor } from "./local/stack-env.js";
import { checkUpgradeAuthority, programDataPda } from "./local/upgradeable.js";
import { health, runPack, uploadPack, type RunReport } from "./local/evidence.js";
import { forceHttp1 } from "@inquest/publisher/http1";

// Before any RPC client: Node 26's fetch would otherwise use HTTP/2 (see http1.ts).
forceHttp1();

const LOCAL_HOST = "127.0.0.1";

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
  /** Last enclave registered by setup --enclave-url (kept across --publisher-mode). */
  enclave?: RecordedEnclave;
}
function loadState(): DevnetState | undefined {
  try {
    return JSON.parse(readFileSync(DEVNET_PATHS.state, "utf8")) as DevnetState;
  } catch {
    return undefined;
  }
}
function loadEnvFileIfAny(): EnvMap {
  try {
    return parseEnvFile(readFileSync(DEVNET_PATHS.env, "utf8"));
  } catch {
    return {};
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

async function checkEnclaveBalance(ctx: Ctx, pubkey: string): Promise<string | null> {
  const bal = await ctx.pool.getBalance(address(pubkey));
  const problem = enclaveFundingProblem(pubkey, bal, ctx.cluster.kind === "devnet");
  say(`    ${"enclave".padEnd(9)} ${pubkey}  ${formatSol(bal)}${problem ? "  <-- FUND THIS WALLET" : ""}`);
  return problem;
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

function gitHead(): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}
function gitDirty(enclave: boolean): string[] {
  return execFileSync("git", ["status", "--porcelain", "--", ...codePathsFor(enclave)], { cwd: REPO_ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
}

// --- enclave inspection (setup --enclave-url) ----------------------------------------------

interface InspectedEnclave {
  url: string;
  current: CurrentEnclave;
  docHash: Uint8Array;
  measurement: Uint8Array;
}

/** GET /health + /attestation, then the same quote verification as verify-enclave. Read-only. */
async function inspectEnclave(args: DevnetArgs, url: string): Promise<InspectedEnclave> {
  step(`enclave ${url}: quote verification`);
  if (!(await enclaveHealthy(url))) throw new DemoFailure(`enclave at ${url} is not healthy (GET /health); start it: pnpm devnet:enclave (docs/devnet.md)`);
  const codeHash = (await health(url))?.code_hash ?? "?";
  const head = gitHead();
  if (codeHash !== head) {
    throw new DemoFailure(
      `the enclave reports code_hash ${codeHash}, HEAD is ${head}. The code_hash is bound into the quote and registered with it: ` +
        "restart the enclave at HEAD (pnpm devnet:enclave), or check out the commit it runs.",
    );
  }
  const dirty = gitDirty(true);
  if (dirty.length && process.env.INQUEST_ALLOW_DIRTY !== "1") {
    throw new DemoFailure(`report-producing or enclave code has uncommitted changes, so code_hash ${head} is not the running code:\n  ${dirty.join("\n  ")}\ncommit first.`);
  }
  const spec =
    args.trustRoots ??
    (process.env.ENCLAVE_TRUST_ROOTS?.trim() || (process.env.ENCLAVE_DEV_PKI_DIR?.trim() ? join(process.env.ENCLAVE_DEV_PKI_DIR.trim(), "root.cert.pem") : ""));
  if (!spec) {
    throw new DemoFailure(
      "no trust roots to verify the enclave quote against: set ENCLAVE_DEV_PKI_DIR (the dir the simulator's Quoting Service uses; " +
        "its root.cert.pem is the local dev root), ENCLAVE_TRUST_ROOTS, or --trust-roots <pem>",
    );
  }
  let trustRoots;
  try {
    trustRoots = trustRootsFromPaths(spec);
  } catch (e) {
    throw new DemoFailure(`trust roots ${spec}: ${(e as Error).message}`);
  }
  const res = await fetch(enclaveUrl(url, "/attestation"), { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new DemoFailure(`GET ${url}/attestation returned ${res.status}`);
  const att = (await res.json()) as Parameters<typeof verifyAttestation>[0];
  const v = verifyAttestation(att, { trustRoots, expect: args.expectRtmr3 ? { rtmr3: args.expectRtmr3 } : {} });
  for (const c of v.checks) if (!c.ok) say(`    ✗ ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
  if (!v.ok || !v.measurement || !v.docHash || !v.trustRoot) {
    throw new DemoFailure(
      `the enclave's quote does not verify against ${spec} (failed checks above). If the simulator's dev PKI was regenerated, ` +
        "start it with the same ENCLAVE_DEV_PKI_DIR as before (docs/devnet.md, Enclave on devnet).",
    );
  }
  say(`    ✓ ${v.checks.length} checks: quote chain, QE identity, signatures, pubkey + code_hash binding, RTMR3, doc_hash`);
  say(`    trust root  ${describeTrustRoot(v.trustRoot.name, v.trustRoot.fingerprint)}`);
  say(`    pubkey      ${v.pubkey}`);
  say(`    code_hash   ${v.codeHash}`);
  say(`    measurement ${toHex(v.measurement)} (RTMR3)`);
  say(`    doc_hash    ${toHex(v.docHash)}`);
  if (!v.codePinned) {
    say("    code measurement not pinned (--expect-rtmr3): registering the RTMR3 this enclave reports. You run the simulator");
    say("    yourself, so this is the operator's own trust (as with local:up); re-runs compare against what is recorded.");
  }
  return {
    url,
    measurement: v.measurement,
    docHash: v.docHash,
    current: {
      pubkey: address(v.pubkey),
      platform: att.platform,
      measurement: toHex(v.measurement),
      docHash: toHex(v.docHash),
      codeHash: v.codeHash,
      trustRootFingerprint: v.trustRoot.fingerprint,
      trustRootName: v.trustRoot.name,
    },
  };
}

function recordedEnclave(fileEnv: EnvMap, state: DevnetState | undefined): RecordedEnclave {
  if (isEnclaveEnv(fileEnv)) {
    return {
      pubkey: fileEnv.ENCLAVE_PUBKEY,
      measurement: fileEnv.ENCLAVE_MEASUREMENT,
      codeHash: fileEnv.INQUEST_CODE_HASH,
      trustRootFingerprint: fileEnv.ENCLAVE_TRUST_ROOT_FINGERPRINT,
    };
  }
  return state?.enclave ?? {};
}

// --- setup -------------------------------------------------------------------------

async function setup(ctx: Ctx): Promise<void> {
  const args = ctx.args;
  const paths = keyPaths(process.env);
  for (const [role, name] of Object.entries(KEY_ENV)) assertEnvValue(name, paths[role as Role]);
  for (const [i, u] of args.rpcUrls.entries()) assertEnvValue(i ? "RPC_URL_FALLBACK" : "RPC_URL", u);
  if (args.enclaveUrl) assertEnvValue("ENCLAVE_URL", args.enclaveUrl);
  say(`    mode: ${args.enclaveUrl ? `ENCLAVE (signer = the enclave at ${args.enclaveUrl}, gate enclave_mode 1)` : "publisher key (gate enclave_mode 0)"}`);
  await ctx.connect();
  const keys = await loadRoleKeys(paths);
  const prev = loadState();
  const prevEnv = loadEnvFileIfAny();
  const recorded = recordedEnclave(prevEnv, prev);

  // The enclave first (read-only): a quote that does not verify stops everything.
  const enclave = args.enclaveUrl ? await inspectEnclave(args, args.enclaveUrl) : undefined;
  if (enclave) {
    const id = identityBlockers({ current: enclave.current, publisher: keys.publisher.address, recorded, rotate: args.rotate, allowPublicKey: args.allowPublicKey });
    if (id.blockers.length) throw new DemoFailure(`enclave setup stopped before sending anything:\n  - ${id.blockers.join("\n  - ")}`);
  }

  step("preflight: programs and balances");
  const problems: string[] = [];
  const config = await configPda();
  const gate = await ctx.pool.getAccount(GATE_PROGRAM_ID);
  if (!gate?.executable) problems.push(deployHint());
  else {
    say(`    gate ${GATE_PROGRAM_ID} deployed  ${ctx.addr(GATE_PROGRAM_ID)}`);
    // init_config only accepts the gate's upgrade authority (contract §7); check before sending.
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
  if (enclave) {
    const p = await checkEnclaveBalance(ctx, enclave.current.pubkey);
    if (p) problems.push(p);
  }
  if (problems.length) throw new DemoFailure(`preflight failed:\n  - ${problems.join("\n  - ")}`);

  const plan = await planSetup(keys.admin.address, keys.publisher.address);
  const sent: LinkedTx[] = [];
  const send = async (label: string, ixs: Instruction[]) => {
    const sig = await sendOk(ctx.pool, ixs, keys.admin);
    sent.push({ label, sig });
    say(`    ${label}: ${ctx.tx(sig)}`);
  };

  step(`SAS credential "inquest" ${plan.credential}`);
  const credAcc = await ctx.pool.getAccount(plan.credential);
  const cred = decideCredential(credAcc, { authority: keys.admin.address, publisher: keys.publisher.address });
  if (cred.action === "create") await send("SAS credential `inquest` created", [plan.credentialIx]);
  else if (cred.action === "exists") say(`    exists, matches (skipped)${cred.notes.length ? `; ${cred.notes.join("; ")}` : ""}`);
  else {
    const authorityOk = !cred.problems.some((p) => p.startsWith("authority") || p.startsWith("owned") || p.startsWith("cannot"));
    if (!authorityOk) throw new DemoFailure(`credential ${plan.credential} differs:\n  - ${cred.problems.join("\n  - ")}`);
    if (enclave) say(`    ${cred.problems.join("; ")} (the enclave step below sets the signers)`);
    else {
      if (!args.update) throw new DemoFailure(`credential ${plan.credential} differs:\n  - ${cred.problems.join("\n  - ")}\n  re-run with --update to set the authorized signers to [publisher]`);
      await send("SAS credential signers updated", [
        changeAuthorizedSignersIx({ payer: keys.admin.address, authority: keys.admin.address, credential: plan.credential, signers: [keys.publisher.address] }),
      ]);
    }
  }
  say(`    ${ctx.addr(plan.credential)}`);

  step(`SAS schema "inquest-asset" v1 ${plan.schema}`);
  const schema = decideSchema(await ctx.pool.getAccount(plan.schema), { credential: plan.credential });
  if (schema.action === "create") await send("SAS schema `inquest-asset` v1 created", [plan.schemaIx]);
  else if (schema.action === "exists") say("    exists, matches (skipped)");
  else throw new DemoFailure(`schema ${plan.schema} differs (SAS schemas are immutable):\n  - ${schema.problems.join("\n  - ")}`);
  say(`    ${ctx.addr(plan.schema)}`);

  const want: WantConfig = {
    admin: keys.admin.address,
    credential: plan.credential,
    schema: plan.schema,
    expectedSigner: enclave ? enclave.current.pubkey : keys.publisher.address,
    maxTier: GATE_POLICY.maxTier,
    requiredBitmap: GATE_POLICY.requiredBitmap,
    maxAgeSecs: GATE_POLICY.maxAgeSecs,
    ...(enclave ? { enclave: { measurement: enclave.measurement } } : {}),
  };
  const policyArgs = {
    credential: want.credential,
    schema: want.schema,
    expected_signer: want.expectedSigner,
    max_tier: want.maxTier,
    required_bitmap: want.requiredBitmap,
    max_age_secs: want.maxAgeSecs,
  };
  let enclaveRecord: Address | undefined;
  if (enclave) {
    enclaveRecord = await enclaveSetup(ctx, { enclave, keys, config, credential: plan.credential, credAcc: await ctx.pool.getAccount(plan.credential), want, recorded, send });
  } else {
    step(`gate config ${config} (expected_signer = publisher, max_tier ${want.maxTier}, required_bitmap ${want.requiredBitmap}, max_age 90 days, enclave_mode 0)`);
    const cfg = decideConfig(await ctx.pool.getAccount(config), want);
    if (cfg.action === "create") {
      await send("gate `init_config`", [await initConfigIx({ ...want, config })]);
    } else if (cfg.action === "exists") {
      say(`    exists, matches (skipped)${args.publisherMode ? "; already in publisher mode" : ""}`);
    } else {
      const list = cfg.problems.join("\n  - ");
      if (!cfg.fixable) throw new DemoFailure(`gate config ${config} differs and its admin is not ADMIN_KEYPAIR, so it cannot be updated from here:\n  - ${list}`);
      // --publisher-mode is consent to leave enclave mode (update_config expected_signer + policy 0); anything else needs --update.
      if (!args.update && !(args.publisherMode && cfg.enclaveOn)) {
        throw new DemoFailure(`gate config ${config} differs:\n  - ${list}\n  re-run \`pnpm devnet:setup ${cfg.enclaveOn ? "--publisher-mode" : "--update"}\` to send update_config${cfg.enclaveOn ? " + set_enclave_policy(0)" : ""}`);
      }
      const ixs: Instruction[] = [];
      if (cfg.fieldsDiffer) ixs.push(gateIx("update_config", { admin: keys.admin.address, config }, policyArgs));
      if (cfg.enclaveOn) ixs.push(setEnclavePolicyIx({ admin: keys.admin.address, config, mode: 0, measurement: new Uint8Array(48) }));
      await send(cfg.enclaveOn ? "gate back to publisher mode: `update_config` + `set_enclave_policy(0)`" : "gate `update_config`", ixs);
      if (cfg.enclaveOn) {
        say("    the enclave stays an authorized SAS signer with its EnclaveRecord, so --enclave-url switches back without re-registering.");
        say("    a live enclave-signed attestation is now refused (UntrustedIssuer) until re-published: pnpm devnet:demo does that.");
      }
    }
    const after = decideConfig(await ctx.pool.getAccount(config), want);
    if (after.action !== "exists") throw new DemoFailure(`gate config ${config} does not match after setup: ${JSON.stringify(after)}`);
    say(`    verified  ${ctx.addr(config)}`);
  }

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
      ...(enclave && enclaveRecord
        ? {
            INQUEST_SIGNER: "enclave",
            ENCLAVE_URL: enclave.url,
            ENCLAVE_PUBKEY: enclave.current.pubkey,
            ENCLAVE_RECORD: enclaveRecord,
            ENCLAVE_MEASUREMENT: enclave.current.measurement,
            ENCLAVE_TRUST_ROOT_FINGERPRINT: enclave.current.trustRootFingerprint,
            INQUEST_CODE_HASH: enclave.current.codeHash,
            ENCLAVE_DATA_DIR: DEVNET_PATHS.enclaveData,
          }
        : {}),
    }),
  );
  // Keep the setup transactions of earlier runs (same cluster + credential) for links.md.
  const keep = prev && prev.genesis === ctx.cluster.genesis && prev.credential === plan.credential ? prev.setupTxs : [];
  const lastEnclave: RecordedEnclave | undefined = enclave
    ? {
        pubkey: enclave.current.pubkey,
        measurement: enclave.current.measurement,
        codeHash: enclave.current.codeHash,
        trustRootFingerprint: enclave.current.trustRootFingerprint,
        trustRootName: enclave.current.trustRootName,
      }
    : prev?.enclave;
  const state: DevnetState = {
    genesis: ctx.cluster.genesis,
    credential: plan.credential,
    setupTxs: [...keep.filter((t) => !sent.some((s) => s.label === t.label)), ...sent],
    ...(lastEnclave ? { enclave: lastEnclave } : {}),
  };
  writeFileSync(DEVNET_PATHS.state, JSON.stringify(state, null, 2) + "\n");
  say(`    wrote ${DEVNET_PATHS.env}`);
  if (enclave) {
    const { created } = ensureEnclaveSecrets(DEVNET_PATHS.secrets);
    say(`    ${created ? "created" : "kept"} ${DEVNET_PATHS.secrets} (ENCLAVE_PUBLISH_TOKEN, API_KEY; mode 0600)`);
    if (created) say("    restart the enclave so it reads them: pnpm devnet:enclave");
  }
  say("");
  say(`devnet setup done (${sent.length ? `${sent.length} transaction(s) sent` : "nothing to do: already set up"}). next: pnpm devnet:demo`);
  say("");
  say(enclave ? WEB_DEVNET_ENCLAVE_HINT : WEB_DEVNET_HINT);
}

async function enclaveSetup(
  ctx: Ctx,
  p: {
    enclave: InspectedEnclave;
    keys: RoleKeys;
    config: Address;
    credential: Address;
    credAcc: Awaited<ReturnType<RpcPool["getAccount"]>>;
    want: WantConfig;
    recorded: RecordedEnclave;
    send: (label: string, ixs: Instruction[]) => Promise<void>;
  },
): Promise<Address> {
  const { enclave, keys, config } = p;
  const admin = keys.admin.address;
  const cur = enclave.current;
  const record = await enclavePda(cur.pubkey);
  step(`enclave mode: signer ${cur.pubkey}, EnclaveRecord ${record}`);
  const signers = p.credAcc ? credentialSigners(p.credAcc) : null;
  const stale = staleCandidates(signers, p.recorded, keys.publisher.address, cur.pubkey);
  const staleRecords = await Promise.all(
    stale.map(async (pk) => ({ pubkey: pk, record: readEnclaveRecord(await ctx.pool.getAccount(await enclavePda(pk))) })),
  );
  const cfgAcc = await ctx.pool.getAccount(config);
  const plan = planEnclaveSetup({
    current: cur,
    publisher: keys.publisher.address,
    credentialSigners: signers,
    record: readEnclaveRecord(await ctx.pool.getAccount(record)),
    staleRecords,
    config: decideConfig(cfgAcc, p.want),
    recorded: p.recorded,
    now: BigInt(Math.floor(Date.now() / 1000)),
    rotate: ctx.args.rotate,
    allowPublicKey: ctx.args.allowPublicKey,
  });
  for (const n of plan.notes) say(`    ${n}`);
  if (plan.blockers.length) throw new DemoFailure(`enclave setup stopped before sending anything:\n  - ${plan.blockers.join("\n  - ")}`);
  if (!plan.steps.length) say("    SAS signers, EnclaveRecord and gate policy already match (skipped)");

  const txs = await enclaveSetupTxs(plan, {
    admin,
    config,
    credential: p.credential,
    configExists: cfgAcc !== null,
    want: p.want,
    current: cur,
    measurement: enclave.measurement,
    docHash: enclave.docHash,
    now: BigInt(Math.floor(Date.now() / 1000)),
  });
  for (const l of txs.lines) say(`    ${l}`);
  if (txs.signers) await p.send("SAS authorized signers = [publisher, enclave]", [txs.signers]);
  if (txs.gate.length) await p.send(`gate enclave mode: ${txs.labels.join(" + ")}`, txs.gate);

  // Read back: the gate must now accept exactly this enclave.
  const after = decideConfig(await ctx.pool.getAccount(config), p.want);
  if (after.action !== "exists") throw new DemoFailure(`gate config ${config} does not match after setup: ${JSON.stringify(after)}`);
  const rec = readEnclaveRecord(await ctx.pool.getAccount(record));
  if (!rec || "invalid" in rec || rec.pubkey !== cur.pubkey || rec.measurement !== cur.measurement) {
    throw new DemoFailure(`EnclaveRecord ${record} does not match after setup`);
  }
  say(`    verified  config enclave_mode 1, expected_signer ${cur.pubkey}  ${ctx.addr(config)}`);
  say(`    verified  EnclaveRecord ${record}, expires ${new Date(Number((rec as EnclaveRecordFields).expiresAt) * 1000).toISOString()}  ${ctx.addr(record)}`);
  return record;
}

// --- demo --------------------------------------------------------------------------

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


interface PublishOutcome {
  action: string;
  attestation: string;
  signatures: string[];
  retried: boolean;
}

class Demo {
  readonly txs: LinkedTx[] = [];
  apiKey = randomBytes(24).toString("hex");
  readonly packSecretKey = randomBytes(32).toString("hex");
  apiUrl: string;
  apiPid: number | undefined;
  codeHash = "";
  credential!: Address;
  schema!: Address;
  config!: Address;
  attestation!: Address;
  /** Enclave mode: the enclave signs; packs, runs and proofs go to it. */
  enclave?: { url: string; pubkey: Address; record: Address; signer: EnclaveSigner; links: LinksSigner };

  constructor(
    readonly ctx: Ctx,
    readonly keys: RoleKeys,
  ) {
    this.apiUrl = `http://${LOCAL_HOST}:${ctx.args.apiPort}`;
  }

  get who(): string {
    return this.enclave ? "enclave" : "publisher";
  }

  record(label: string, sig: string): void {
    this.txs.push({ label, sig });
    say(`           ${this.ctx.tx(sig)}`);
  }

  async startApi(): Promise<void> {
    this.codeHash = gitHead();
    const dirty = gitDirty(false);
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
    const up = await uploadPack(this.apiUrl, join(PATHS.packs, variant), this.apiKey);
    expect(up.asset_id === DEMO_ASSET_ID, `pack ${variant} is for ${up.asset_id}, expected ${DEMO_ASSET_ID}`);
    say(`  upload   fixtures/packs/${variant} -> ${up.pack_id}${this.enclave ? " (sealed inside the enclave)" : ""}`);
    const report = await runPack(this.apiUrl, up.pack_id, this.apiKey);
    expect(report.code_hash === this.codeHash, `report code_hash ${report.code_hash} != ${this.codeHash}`);
    say(`  run      overall ${report.overall}, tier ${report.tier}, checks_bitmap ${report.checks_bitmap}, NAV ${fmtNav(report.nav.total_minor, report.nav.currency)}${this.enclave ? " (pipeline inside the enclave)" : ""}`);
    say(`           evidence_root ${report.evidence_root}`);
    return { pack_id: up.pack_id, report };
  }

  async publish(packId: string): Promise<PublishOutcome> {
    return this.enclave ? this.publishViaEnclave(packId) : this.publishWithPublisher(packId);
  }

  /** Publisher reconcile in-process: report pulled from the API by pack_id with the API key, publisher key signs. */
  async publishWithPublisher(packId: string): Promise<ReconcileResult & { retried: boolean }> {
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

  /** POST {ENCLAVE_URL}/publish {pack_id}: the enclave reconciles from its own sealed report and signs with its key. */
  async publishViaEnclave(packId: string): Promise<PublishOutcome> {
    const e = this.enclave!;
    for (let attempt = 0; ; attempt++) {
      try {
        const log = await e.signer.publish(packId);
        expect(log.pack_id === packId, `enclave publish log is for ${log.pack_id}, expected ${packId}`);
        say(`  publish  [enclave key, POST /publish] action=${log.action} attestation=${log.attestation}${attempt ? ` (after ${attempt} retr${attempt > 1 ? "ies" : "y"})` : ""}`);
        return { action: log.action, attestation: log.attestation ?? "", signatures: log.signatures, retried: attempt > 0 };
      } catch (err) {
        const msg = (err as Error).message;
        if (err instanceof DemoFailure || !TRANSIENT_PUBLISH_RE.test(msg) || attempt >= 3) throw err;
        say(`    (enclave publish: ${msg.slice(0, 160)}; retrying, the enclave re-reads the chain)`);
        await sleep(3_000 * (attempt + 1));
      }
    }
  }

  async attestedRoot(): Promise<string | null> {
    const acc = await this.ctx.pool.getAccount(this.attestation);
    if (!acc || acc.owner !== SAS_PROGRAM_ID) return null;
    return toHex(decodeAttestationData(decodeAttestationAccount(acc.data).data).evidence_root);
  }

  async attestedSigner(): Promise<string | null> {
    const acc = await this.ctx.pool.getAccount(this.attestation);
    if (!acc || acc.owner !== SAS_PROGRAM_ID) return null;
    return decodeAttestationAccount(acc.data).signer;
  }

  requireIx(): Instruction {
    return requireVerifiedWithEnclaveIx({
      assetId: DEMO_ASSET_ID,
      config: this.config,
      attestation: this.attestation,
      ...(this.enclave ? { enclaveRecord: this.enclave.record } : {}),
    });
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
    say(`  gate     require_verified(${DEMO_ASSET_ID})${this.enclave ? " + EnclaveRecord" : ""} OK (caller pays)  tx=${g.signature}`);
    say(`           Verified event: NAV ${fmtNav(ev.nav_total_minor, ev.nav_currency)}, tier ${ev.tier}, checks_bitmap ${ev.checks_bitmap}`);
    say(`           evidence_root ${ev.evidence_root}  expiry ${new Date(Number(ev.expiry) * 1000).toISOString()}`);
    expect(ev.evidence_root === report.evidence_root, `event evidence_root ${ev.evidence_root} != report ${report.evidence_root}`);
    expect(ev.inputs_hash === report.inputs_hash, "event inputs_hash != report");
    expect(ev.nav_total_minor === BigInt(report.nav.total_minor), "event NAV != report NAV");
    expect(ev.tier === report.tier && ev.checks_bitmap === report.checks_bitmap, "event tier/bitmap != report");
    expect(ev.attestation === attestation, "event attestation != published attestation");
    this.record(label, g.signature);
  }

  async expectSigner(): Promise<void> {
    const want = this.enclave ? this.enclave.pubkey : this.keys.publisher.address;
    const got = await this.attestedSigner();
    expect(got === want, `attestation signer is ${got}, expected the ${this.who} key ${want}`);
  }

  // --- steps -------------------------------------------------------------------

  clean?: { pack_id: string; report: RunReport };

  async pass(): Promise<void> {
    say(`[pass] clean evidence pack -> PASS -> attestation (${this.who} key) -> gate lets the caller through`);
    const before = await this.attestedSigner();
    const clean = await this.uploadAndRun("clean");
    expect(clean.report.overall === "PASS", `clean pack: expected PASS, got ${clean.report.overall}`);
    expect(clean.report.checks_bitmap === 127, `clean pack: expected checks_bitmap 127, got ${clean.report.checks_bitmap}`);
    const log = await this.publish(clean.pack_id);
    expect(["create", "refresh", "unchanged"].includes(log.action), `PASS publish: expected create/refresh/unchanged, got ${log.action}`);
    expect(log.attestation === this.attestation, `publisher wrote ${log.attestation}, expected ${this.attestation}`);
    if (before && this.enclave && before !== this.enclave.pubkey) {
      // An attestation signed by another key (e.g. the publisher, before enclave mode) is not acceptable in mode 1.
      expect(log.action === "refresh", `the live attestation was signed by ${before}; expected the enclave to replace it (refresh), got ${log.action}`);
      say(`           replaced the attestation signed by ${before} (CloseAttestation signed by the enclave, an authorized signer)`);
    }
    if (log.signatures[0]) this.record(`PASS attestation published (${log.action}, ${this.who})`, log.signatures[0]);
    expect((await this.attestedRoot()) === clean.report.evidence_root, "attested evidence_root != report");
    await this.expectSigner();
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
    if (log.signatures[0]) this.record(`attestation revoked: SAS \`CloseAttestation\` (${this.who})`, log.signatures[0]);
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
    if (log.signatures[0]) this.record(`PASS attestation re-published (${log.action}, ${this.who})`, log.signatures[0]);
    expect((await this.attestedRoot()) === clean.report.evidence_root, "re-published attestation has the wrong evidence_root");
    await this.expectSigner();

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
    say(`  $ inquest-cli ${args.slice(1).join(" ")}${this.enclave ? "   (proof served by the enclave)" : ""}`);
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
    say(`[end state] live PASS attestation signed by the ${this.who} key; the gate accepts it`);
    const clean = this.clean;
    expect(clean, "final needs the clean pack");
    await this.expectSigner();
    await this.expectGatePass(clean.report, this.attestation, "`require_verified` OK on the live attestation (end state)");
    say(`  attestation ${this.ctx.addr(this.attestation)}`);
  }
}

/** Enclave-mode demo preflight: the running enclave is the registered one and /publish accepts our token. */
async function enclavePreflight(ctx: Ctx, d: Demo, fileEnv: EnvMap): Promise<void> {
  const url = fileEnv.ENCLAVE_URL!;
  const pubkey = address(fileEnv.ENCLAVE_PUBKEY!);
  const record = address(fileEnv.ENCLAVE_RECORD!);
  step(`preflight: enclave ${url}`);
  if (!(await enclaveHealthy(url))) throw new DemoFailure(`enclave at ${url} is not healthy; start it: pnpm devnet:enclave`);
  const codeHash = (await health(url))?.code_hash ?? "?";
  const att = await fetchEnclaveAttestation(url);
  const res = await fetch(enclaveUrl(url, "/attestation"), { redirect: "error" });
  const raw = (await res.json()) as { trust_root_fingerprint?: string | null };
  const changes = diagnoseEnclave(
    { pubkey, measurement: fileEnv.ENCLAVE_MEASUREMENT, codeHash: fileEnv.INQUEST_CODE_HASH, trustRootFingerprint: fileEnv.ENCLAVE_TRUST_ROOT_FINGERPRINT },
    {
      pubkey: att.pubkey,
      platform: att.platform,
      measurement: toHex(att.measurement),
      docHash: toHex(att.docHash),
      codeHash,
      trustRootFingerprint: raw.trust_root_fingerprint ?? "?",
      trustRootName: "",
    },
  );
  if (changes.length) {
    throw new DemoFailure(`the running enclave is not the one registered by devnet:setup:\n  * ${changes.join("\n  * ")}\nfix the enclave as above, or re-register what is running now: pnpm devnet:setup --enclave-url ${url} --rotate`);
  }
  say(`    enclave key ${att.pubkey} = registered ENCLAVE_PUBKEY; code_hash ${codeHash}; measurement and dev root unchanged`);
  const head = gitHead();
  expect(head === codeHash, `HEAD is ${head} but the enclave runs (and was registered for) ${codeHash}; check out ${codeHash}`);
  const dirty = gitDirty(true);
  expect(!dirty.length || process.env.INQUEST_ALLOW_DIRTY === "1", `uncommitted report-producing/enclave code; the enclave's code_hash would not be the running code:\n  ${dirty.join("\n  ")}`);

  const rec = readEnclaveRecord(await ctx.pool.getAccount(record));
  expect(rec && !("invalid" in rec), `EnclaveRecord ${record} is missing on-chain${rec && "invalid" in rec ? ` (${rec.invalid})` : ""}; re-run pnpm devnet:setup --enclave-url ${url}`);
  const r = rec as EnclaveRecordFields;
  expect(r.pubkey === pubkey && r.measurement === toHex(att.measurement), `EnclaveRecord ${record} is for another key/measurement; re-run pnpm devnet:setup --enclave-url ${url}`);
  const now = BigInt(Math.floor(Date.now() / 1000));
  expect(r.expiresAt > now + 600n, `EnclaveRecord ${record} expires ${new Date(Number(r.expiresAt) * 1000).toISOString()}; re-run pnpm devnet:setup --enclave-url ${url} to renew`);
  say(`    EnclaveRecord ${record} matches, expires ${new Date(Number(r.expiresAt) * 1000).toISOString()}`);

  let secrets: EnvMap;
  try {
    secrets = parseEnvFile(readFileSync(DEVNET_PATHS.secrets, "utf8"));
  } catch {
    throw new DemoFailure(`no ${DEVNET_PATHS.secrets}; run pnpm devnet:setup --enclave-url ${url} (or start the enclave with pnpm devnet:enclave)`);
  }
  const token = secrets.ENCLAVE_PUBLISH_TOKEN;
  expect(token && secrets.API_KEY, `${DEVNET_PATHS.secrets} is incomplete; re-run pnpm devnet:setup --enclave-url ${url}`);
  // Probe: empty body with our token -> 400 means the token is accepted and /publish is live (nothing is published).
  const probe = await fetch(enclaveUrl(url, "/publish"), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: "{}",
    redirect: "error",
  });
  const problem = publishProbeProblem(probe.status);
  expect(!problem, problem ?? "");
  say("    POST /publish accepts ENCLAVE_PUBLISH_TOKEN from .devnet/enclave-secrets");
  const low = await checkEnclaveBalance(ctx, att.pubkey);
  if (low) throw new DemoFailure(low);

  // setup recorded which root the quote verified against (state.json); locally the dev root.
  const rootName = loadState()?.enclave?.trustRootName ?? "trust root";
  d.apiUrl = url;
  d.apiKey = secrets.API_KEY!;
  d.codeHash = codeHash;
  d.enclave = {
    url,
    pubkey,
    record,
    signer: new EnclaveSigner(url, globalThis.fetch, token),
    links: {
      kind: "enclave",
      pubkey,
      record,
      measurement: toHex(att.measurement),
      trustRoot: describeTrustRoot(rootName, fileEnv.ENCLAVE_TRUST_ROOT_FINGERPRINT!),
      devRoot: isDevRoot(rootName),
    },
  };
}

async function demo(ctx: Ctx, fileEnv: Record<string, string>): Promise<void> {
  const paths = keyPaths(process.env, fileEnv);
  const enclaveMode = isEnclaveEnv(fileEnv);
  say(`    mode: ${enclaveMode ? `ENCLAVE (signer ${fileEnv.ENCLAVE_PUBKEY} at ${fileEnv.ENCLAVE_URL})` : "publisher key"}`);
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
    expectedSigner: enclaveMode ? address(fileEnv.ENCLAVE_PUBKEY!) : keys.publisher.address,
    maxTier: GATE_POLICY.maxTier,
    requiredBitmap: GATE_POLICY.requiredBitmap,
    maxAgeSecs: GATE_POLICY.maxAgeSecs,
    ...(enclaveMode ? { enclave: { measurement: fromHex(fileEnv.ENCLAVE_MEASUREMENT!) } } : {}),
  };
  const cfg = decideConfig(await ctx.pool.getAccount(d.config), want);
  expect(
    cfg.action === "exists",
    `gate config is not set up for ${enclaveMode ? "this enclave" : "these keys"} (${cfg.action}${cfg.action === "differs" ? `: ${cfg.problems.join("; ")}` : ""}); run pnpm devnet:setup${enclaveMode ? ` --enclave-url ${fileEnv.ENCLAVE_URL}` : ""}`,
  );
  say(`    gate config ${d.config} matches (enclave_mode ${enclaveMode ? "1, expected_signer = enclave" : "0, expected_signer = publisher"})`);
  const low = await checkBalances(ctx, keys, enclaveMode ? ["caller"] : ["publisher", "caller"]);
  if (low.length) throw new DemoFailure(`fund these wallets first:\n  - ${low.join("\n  - ")}`);
  if (enclaveMode) await enclavePreflight(ctx, d, fileEnv);

  const onSignal = () => {
    void d.stopApi().finally(() => process.exit(130));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    if (!enclaveMode) await d.startApi();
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
    ...(d.enclave ? { signer: d.enclave.links } : {}),
    setupTxs: state && state.genesis === ctx.cluster.genesis && state.credential === d.credential ? state.setupTxs : [],
    demoTxs: d.txs,
  });
  mkdirSync(DEVNET_DIR, { recursive: true });
  writeFileSync(DEVNET_PATHS.links, md);
  say("");
  say(`ALL GOOD: pass, tamper, proof, end state${d.enclave ? " (signed inside the enclave)" : ""}. README section written to ${DEVNET_PATHS.links}:`);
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
    ENCLAVE_URL: process.env.ENCLAVE_URL,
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
