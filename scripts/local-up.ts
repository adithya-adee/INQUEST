// pnpm local:up — the whole INQUEST stack on this machine (127.0.0.1 only):
// solana-test-validator with SAS + gate preloaded, ephemeral keys, SAS credential
// + schema, gate init_config, .localnet/env, and the evidence API in the background.
// With ENCLAVE_URL (or --enclave-url) the enclave key becomes the attestation signer.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createSolanaRpc, getAddressDecoder, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import {
  GATE_PROGRAM_ID,
  SAS_PROGRAM_ID,
  configPda,
  createRpcChainClient,
  loadKeypairFromEnv,
  planSetup,
  toHex,
} from "@inquest/publisher";
import { UP_USAGE, UsageError, parseUpArgs } from "./local/args.js";
import { assertEnvValue, formatEnvFile, type EnvMap } from "./local/env-file.js";
import {
  ENCLAVE_MODE_RECORD,
  enclavePda,
  initConfigIx,
  registerEnclaveIx,
  setEnclavePolicyIx,
} from "./local/gate-ix.js";
import { KEY_ROLES, LOCAL_HOST, LOCALNET_DIR, PATHS, REPO_ROOT, RPC_URL, keyPath } from "./local/paths.js";
import {
  airdrop,
  isAlive,
  isOurProcess,
  isExecutable,
  portFree,
  readPids,
  removeIfExists,
  rpcHealthy,
  startBackground,
  stopGroup,
  tailFile,
  waitFor,
  writeNewKey,
  writePids,
  type Pids,
} from "./local/runtime.js";
import { changeAuthorizedSignersIx } from "./local/sas-signers.js";
import { enclaveHealthy, fetchEnclaveAttestation, type EnclaveAttestation } from "./local/signer.js";
import { health } from "./local/evidence.js";

import { GATE_POLICY } from "./local/policy.js";
const GOSSIP_PORT = "8901";
const DYNAMIC_PORT_RANGE = "8902-9100";
const ENCLAVE_DEFAULT_TTL_SECS = 30n * 24n * 3600n;
// Report-producing paths the evidence API's code_hash guard checks (evidence-api/src/config.ts).
const CODE_PATHS = ["evidence-api", "packages/core", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"];

const say = (s: string) => process.stdout.write(`${s}\n`);
const step = (s: string) => say(`==> ${s}`);

function gitHead(): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}
function gitDirty(): string[] {
  return execFileSync("git", ["status", "--porcelain", "--", ...CODE_PATHS], { cwd: REPO_ROOT, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
}

async function stopExisting(): Promise<void> {
  const pids = readPids();
  const live = (Object.entries(pids) as [keyof Pids, number | undefined][]).filter(
    ([name, pid]) => pid !== undefined && isOurProcess(name, pid),
  );
  if (live.length === 0) return;
  step(`stopping the previous local stack (${live.map(([k]) => k).join(", ")})`);
  for (const [, pid] of live) await stopGroup(pid!);
}

function ensureGateBinary(): void {
  if (existsSync(PATHS.gateSo)) return;
  step("building the gate (cargo build-sbf)");
  execFileSync("cargo", ["build-sbf", "--manifest-path", "programs/gate/Cargo.toml"], { cwd: REPO_ROOT, stdio: "inherit" });
}

async function main(): Promise<number> {
  const args = parseUpArgs(process.argv.slice(2), process.env);
  if ("help" in args) {
    say(UP_USAGE);
    return 0;
  }
  const apiUrl = `http://${LOCAL_HOST}:${args.apiPort}`;
  // Fail before starting anything if a path or URL can't be written to .localnet/env.
  assertEnvValue("ADMIN_KEYPAIR", PATHS.keys);
  if (args.enclaveUrl) assertEnvValue("ENCLAVE_URL", args.enclaveUrl);

  if (!existsSync(PATHS.sasSo)) throw new Error(`SAS binary missing at ${PATHS.sasSo}`);
  ensureGateBinary();
  await stopExisting();
  if (await rpcHealthy(RPC_URL)) throw new Error(`something is already serving RPC on ${RPC_URL}; stop it first`);
  if (!(await portFree(args.apiPort))) throw new Error(`port ${args.apiPort} is in use; stop whatever holds it or pass --api-port`);

  const codeHash = gitHead();
  const dirty = gitDirty();
  if (dirty.length && process.env.INQUEST_ALLOW_DIRTY !== "1") {
    throw new Error(
      `report-producing code has uncommitted changes; the evidence API would refuse to start:\n  ${dirty.join("\n  ")}\n` +
        "commit them first (replay compares code_hash with HEAD).",
    );
  }

  mkdirSync(LOCALNET_DIR, { recursive: true });
  for (const p of [PATHS.keys, PATHS.env, PATHS.state, PATHS.pids]) removeIfExists(p);
  mkdirSync(PATHS.logs, { recursive: true });

  step("generating ephemeral keys in .localnet/keys/");
  for (const role of KEY_ROLES) writeNewKey(keyPath(role));
  const keyEnv = {
    ADMIN_KEYPAIR: keyPath("admin"),
    PUBLISHER_KEYPAIR: keyPath("publisher"),
    CALLER_KEYPAIR: keyPath("caller"),
  };
  const admin = await loadKeypairFromEnv("ADMIN_KEYPAIR", keyEnv);
  const publisher = await loadKeypairFromEnv("PUBLISHER_KEYPAIR", keyEnv);
  const caller = await loadKeypairFromEnv("CALLER_KEYPAIR", keyEnv);
  say(`    admin     ${admin.address}`);
  say(`    publisher ${publisher.address}`);
  say(`    caller    ${caller.address}`);

  let enclave: EnclaveAttestation | undefined;
  if (args.enclaveUrl) {
    if (!(await enclaveHealthy(args.enclaveUrl))) throw new Error(`enclave service at ${args.enclaveUrl} is not healthy (GET /health); start it first`);
    step(`fetching enclave attestation from ${args.enclaveUrl}/attestation`);
    enclave = await fetchEnclaveAttestation(args.enclaveUrl);
    say(`    enclave   ${enclave.pubkey} platform=${enclave.platform} measurement=${toHex(enclave.measurement).slice(0, 16)}…`);
  }

  step("starting solana-test-validator (SAS + gate preloaded)");
  const pids: Pids = {};
  pids.validator = startBackground(
    "solana-test-validator",
    [
      "--reset",
      "--ledger", PATHS.ledger,
      "--bind-address", LOCAL_HOST,
      "--rpc-port", "8899",
      // keep gossip/TPU off the evidence API port (the default range starts at 8000)
      "--gossip-port", GOSSIP_PORT,
      "--dynamic-port-range", DYNAMIC_PORT_RANGE,
      "--bpf-program", SAS_PROGRAM_ID, PATHS.sasSo,
      "--bpf-program", GATE_PROGRAM_ID, PATHS.gateSo,
      "--quiet",
    ],
    { cwd: REPO_ROOT, env: process.env, logFile: join(PATHS.logs, "validator.log") },
  );
  writePids(pids);
  try {
    await waitFor("validator RPC", () => rpcHealthy(RPC_URL), 90_000, () => isAlive(pids.validator!));
  } catch (e) {
    throw new Error(`${(e as Error).message}\n${tailFile(join(PATHS.logs, "validator.log"))}`, { cause: e });
  }
  for (const [name, id] of [["SAS", SAS_PROGRAM_ID], ["gate", GATE_PROGRAM_ID]] as const) {
    if (!(await isExecutable(RPC_URL, id))) throw new Error(`${name} program ${id} is not deployed on the validator`);
  }
  say(`    RPC ${RPC_URL} healthy; SAS ${SAS_PROGRAM_ID} and gate ${GATE_PROGRAM_ID} loaded`);

  step("airdropping SOL");
  const funded: [string, Address, bigint][] = [
    ["admin", admin.address, 100n],
    ["publisher", publisher.address, 100n],
    ["caller", caller.address, 10n],
  ];
  if (enclave) funded.push(["enclave", enclave.pubkey, 100n]);
  for (const [who, to, sol] of funded) {
    await airdrop(RPC_URL, to, sol);
    say(`    ${who} +${sol} SOL`);
  }

  const adminChain = createRpcChainClient({ rpcUrl: RPC_URL, payer: admin });
  const send = async (label: string, ixs: Instruction[], signer: KeyPairSigner = admin) => {
    const chain = signer === admin ? adminChain : createRpcChainClient({ rpcUrl: RPC_URL, payer: signer });
    say(`    ${label}: ${await chain.send(ixs)}`);
  };

  step("SAS setup: credential \"inquest\" + schema \"inquest-asset\" v1");
  const sas = await planSetup(admin.address, publisher.address);
  await send(`credential ${sas.credential}`, [sas.credentialIx]);
  await send(`schema ${sas.schema}`, [sas.schemaIx]);
  if (enclave) {
    await send(
      "authorized signers = [publisher, enclave]",
      [changeAuthorizedSignersIx({ payer: admin.address, authority: admin.address, credential: sas.credential, signers: [publisher.address, enclave.pubkey] })],
    );
  }

  const expectedSigner = enclave ? enclave.pubkey : publisher.address;
  const config = await configPda();
  step(`gate init_config (expected_signer = ${enclave ? "enclave" : "publisher"}, max_tier ${GATE_POLICY.maxTier}, required_bitmap ${GATE_POLICY.requiredBitmap}, max_age 90 days)`);
  await send(`config ${config}`, [
    initConfigIx({
      admin: admin.address,
      config,
      credential: sas.credential,
      schema: sas.schema,
      expectedSigner,
      maxTier: GATE_POLICY.maxTier,
      requiredBitmap: GATE_POLICY.requiredBitmap,
      maxAgeSecs: GATE_POLICY.maxAgeSecs,
    }),
  ]);

  let enclaveRecord: Address | undefined;
  if (enclave) {
    enclaveRecord = await enclavePda(enclave.pubkey);
    const now = BigInt(Math.floor(Date.now() / 1000));
    step("gate register_enclave + set_enclave_policy(mode 1)");
    await send(`enclave record ${enclaveRecord}`, [
      registerEnclaveIx({
        admin: admin.address,
        config,
        enclave: enclaveRecord,
        pubkey: enclave.pubkey,
        platform: enclave.platform,
        measurement: enclave.measurement,
        docHash: enclave.docHash,
        expiresAt: enclave.expiresAt ?? now + ENCLAVE_DEFAULT_TTL_SECS,
      }),
      setEnclavePolicyIx({ admin: admin.address, config, mode: ENCLAVE_MODE_RECORD, measurement: enclave.measurement }),
    ]);
  }
  await verifyConfig(config, expectedSigner);

  const env: EnvMap = {
    RPC_URL,
    SAS_PROGRAM_ID,
    GATE_PROGRAM_ID,
    SAS_CREDENTIAL: sas.credential,
    SAS_SCHEMA: sas.schema,
    GATE_CONFIG: config,
    ...keyEnv,
    API_KEY: randomBytes(24).toString("hex"),
    PACK_SECRET_KEY: randomBytes(32).toString("hex"),
    EVIDENCE_API_URL: apiUrl,
    INQUEST_CODE_HASH: codeHash,
    INQUEST_SIGNER: enclave ? "enclave" : "local",
    ...(enclave && args.enclaveUrl
      ? {
          ENCLAVE_URL: args.enclaveUrl,
          ENCLAVE_PUBKEY: enclave.pubkey,
          ENCLAVE_RECORD: enclaveRecord!,
          // Bearer token for the enclave's POST /publish; the enclave reads it at startup.
          ENCLAVE_PUBLISH_TOKEN: randomBytes(24).toString("hex"),
        }
      : {}),
  };
  writeFileSync(PATHS.env, formatEnvFile(env, "INQUEST local stack (pnpm local:up). Ephemeral: regenerated on every local:up."), { mode: 0o600 });
  say(`    wrote ${PATHS.env}`);

  step(`starting the evidence API on ${apiUrl}`);
  const apiLog = join(PATHS.logs, "evidence-api.log");
  pids.api = startBackground(join(REPO_ROOT, "evidence-api/node_modules/.bin/tsx"), ["src/server.ts"], {
    cwd: join(REPO_ROOT, "evidence-api"),
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      INQUEST_ENV_FILE: "none", // never read a .env; everything comes from here
      API_KEY: env.API_KEY,
      PACK_SECRET_KEY: env.PACK_SECRET_KEY,
      INQUEST_CODE_HASH: codeHash,
      EVIDENCE_API_URL: apiUrl,
      HOST: LOCAL_HOST,
      PORT: String(args.apiPort),
      DATA_DIR: PATHS.data,
      ...(process.env.INQUEST_ALLOW_DIRTY === "1" ? { INQUEST_ALLOW_DIRTY: "1" } : {}),
    },
    logFile: apiLog,
  });
  writePids(pids);
  try {
    await waitFor("evidence API", async () => (await health(apiUrl))?.code_hash === codeHash, 60_000, () => isAlive(pids.api!));
  } catch (e) {
    throw new Error(`${(e as Error).message}\n${tailFile(apiLog)}`, { cause: e });
  }
  say(`    healthy, code_hash ${codeHash}`);

  say("");
  say(`local stack up. signer: ${enclave ? `enclave ${enclave.pubkey}` : `local publisher ${publisher.address}`}`);
  say(`  env:   ${PATHS.env}   (set -a; . .localnet/env; set +a)`);
  say(`  logs:  ${PATHS.logs}`);
  say("  next:  pnpm local:demo all      stop: pnpm local:down");
  return 0;
}

/** Read Config back (contract §6 offsets) and check the fields we just set. */
async function verifyConfig(config: Address, expectedSigner: Address): Promise<void> {
  const { value } = await createSolanaRpc(RPC_URL).getAccountInfo(config, { encoding: "base64", commitment: "confirmed" }).send();
  if (!value || value.owner !== GATE_PROGRAM_ID) throw new Error(`gate config ${config} was not created`);
  const b = Buffer.from(value.data[0], "base64");
  if (b.length !== 215) throw new Error(`gate config is ${b.length} bytes, expected 215`);
  const signer = getAddressDecoder().decode(b.subarray(106, 138));
  if (signer !== expectedSigner) throw new Error(`config expected_signer ${signer} != ${expectedSigner}`);
  if (b[138] !== GATE_POLICY.maxTier || b.readUInt32LE(139) !== GATE_POLICY.requiredBitmap) throw new Error("config policy mismatch");
  say(`    config verified: expected_signer ${signer}, enclave_mode ${b[151]}`);
}

try {
  process.exitCode = await main();
} catch (e) {
  if (e instanceof UsageError) process.stderr.write(`local:up: ${e.message}\n${UP_USAGE}\n`);
  else process.stderr.write(`local:up FAILED: ${(e as Error).message}\n  (pnpm local:down stops anything that did start)\n`);
  process.exitCode = 1;
}
