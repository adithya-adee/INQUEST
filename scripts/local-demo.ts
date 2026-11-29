// pnpm local:demo [pass|tamper|proof|replay|all]
// Runs the INQUEST story against the local stack from `pnpm local:up`. Every step
// prints what it did and asserts the outcome; any surprise exits non-zero.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { address, createSolanaRpc, type Signature } from "@solana/kit";
import { SAS_PROGRAM_ID, configPda, createRpcChainClient, decodeAttestationAccount, decodeAttestationData, deriveWith, loadKeypairFromEnv, toHex } from "@inquest/publisher";
import { describeGateError } from "@inquest/cli";
import { DEMO_USAGE, UsageError, parseDemoArgs, type DemoStep } from "./local/args.js";
import { readEnvFile, type EnvMap } from "./local/env-file.js";
import { gateErrorFromIdl, findVerifiedEvent, requireVerifiedWithEnclaveIx, type VerifiedEvent } from "./local/gate-ix.js";
import { DEMO_ASSET_ID, PATHS, REPO_ROOT } from "./local/paths.js";
import { assertLocalUrl, transactionLogs } from "./local/runtime.js";
import { EnclaveSigner, LocalPublisherSigner, fetchEnclaveAttestation, type PublishLog, type Signer } from "./local/signer.js";
import { runPack, uploadPack, type RunReport } from "./local/evidence.js";
import { forceHttp1 } from "@inquest/publisher/http1";

// Before any RPC client: Node 26's fetch would otherwise use HTTP/2 (see http1.ts).
forceHttp1();

class DemoFailure extends Error {}

const say = (s = "") => process.stdout.write(`${s}\n`);
function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new DemoFailure(msg);
}
const fmtNav = (minor: bigint | number | string, cur: string) => {
  const m = BigInt(minor);
  const neg = m < 0n;
  const a = neg ? -m : m;
  return `${neg ? "-" : ""}${cur} ${(a / 100n).toLocaleString("en-US")}.${(a % 100n).toString().padStart(2, "0")}`;
};

interface DemoState {
  clean?: { pack_id: string; pack_secret: string; evidence_root: string };
}
const loadState = (): DemoState => {
  try {
    return JSON.parse(readFileSync(PATHS.state, "utf8")) as DemoState;
  } catch {
    return {};
  }
};
const saveState = (s: DemoState) => writeFileSync(PATHS.state, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });

/** Child processes get only PATH/HOME/TMPDIR plus the local stack env: no inherited RPC or keys. */
function childEnv(env: EnvMap): NodeJS.ProcessEnv {
  const keep = ["PATH", "HOME", "TMPDIR", "TERM"].filter((k) => process.env[k]);
  return { ...Object.fromEntries(keep.map((k) => [k, process.env[k]])), ...env };
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; out: string; err: string }> {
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

class Demo {
  readonly signer: Signer;
  state = loadState();
  private enclaveChecked = false;

  constructor(readonly env: EnvMap) {
    assertLocalUrl(env.RPC_URL!);
    assertLocalUrl(env.EVIDENCE_API_URL!);
    const shellEnclave = process.env.ENCLAVE_URL?.trim();
    if (shellEnclave && shellEnclave !== env.ENCLAVE_URL) {
      throw new DemoFailure(`ENCLAVE_URL=${shellEnclave} but the stack was brought up for ${env.ENCLAVE_URL ?? "the local publisher key"}; re-run pnpm local:up`);
    }
    this.signer = env.ENCLAVE_URL
      ? new EnclaveSigner(env.ENCLAVE_URL, globalThis.fetch, env.ENCLAVE_PUBLISH_TOKEN)
      : new LocalPublisherSigner(env);
  }

  get rpc() {
    return this.env.RPC_URL!;
  }
  get api() {
    return this.env.EVIDENCE_API_URL!;
  }

  async uploadAndRun(variant: string): Promise<{ pack_id: string; pack_secret: string; report: RunReport }> {
    const up = await uploadPack(this.api, join(PATHS.packs, variant));
    expect(up.asset_id === DEMO_ASSET_ID, `pack ${variant} is for ${up.asset_id}, expected ${DEMO_ASSET_ID}`);
    say(`  upload   fixtures/packs/${variant} -> ${up.pack_id} (asset ${up.asset_id})`);
    const report = await runPack(this.api, up.pack_id);
    expect(report.code_hash === this.env.INQUEST_CODE_HASH, `report code_hash ${report.code_hash} != ${this.env.INQUEST_CODE_HASH}`);
    say(`  run      overall ${report.overall}, tier ${report.tier}, checks_bitmap ${report.checks_bitmap}, NAV ${fmtNav(report.nav.total_minor, report.nav.currency)}`);
    say(`           evidence_root ${report.evidence_root}`);
    return { pack_id: up.pack_id, pack_secret: up.pack_secret, report };
  }

  async publish(packId: string): Promise<PublishLog> {
    if (this.env.ENCLAVE_URL && !this.enclaveChecked) {
      // The gate trusts exactly ENCLAVE_PUBKEY; a restarted enclave with another key would be refused.
      const att = await fetchEnclaveAttestation(this.env.ENCLAVE_URL);
      expect(att.pubkey === this.env.ENCLAVE_PUBKEY, `enclave key ${att.pubkey} != registered ENCLAVE_PUBKEY ${this.env.ENCLAVE_PUBKEY}; re-run pnpm local:up`);
      this.enclaveChecked = true;
    }
    const log = await this.signer.publish(packId);
    expect(log.pack_id === packId, `publisher log is for ${log.pack_id}, expected ${packId}`);
    say(`  publish  [${this.signer.kind} signer] action=${log.action} attestation=${log.attestation}${log.signatures[0] ? ` tx=${log.signatures[0]}` : ""}`);
    return log;
  }

  async gate(assetId: string): Promise<{ ok: true; signature: string; event: VerifiedEvent } | { ok: false; code?: number; name?: string; message: string }> {
    const caller = await loadKeypairFromEnv("CALLER_KEYPAIR", this.env);
    const d = await deriveWith(assetId, address(this.env.SAS_CREDENTIAL!), address(this.env.SAS_SCHEMA!));
    const ix = requireVerifiedWithEnclaveIx({
      assetId,
      config: await configPda(),
      attestation: d.attestation,
      ...(this.env.ENCLAVE_RECORD ? { enclaveRecord: address(this.env.ENCLAVE_RECORD) } : {}),
    });
    try {
      const signature = await createRpcChainClient({ rpcUrl: this.rpc, payer: caller }).send([ix]);
      const event = findVerifiedEvent(await transactionLogs(this.rpc, signature as Signature));
      if (!event) throw new DemoFailure(`require_verified succeeded (${signature}) but no Verified event was found in its logs`);
      return { ok: true, signature, event };
    } catch (e) {
      if (e instanceof DemoFailure) throw e;
      const f = describeGateError(e);
      const name = f.error_code !== undefined ? (f.error_name ?? gateErrorFromIdl(f.error_code)) : undefined;
      return { ok: false, ...(f.error_code !== undefined ? { code: f.error_code } : {}), ...(name ? { name } : {}), message: f.message };
    }
  }

  async attestedRoot(assetId: string): Promise<string | null> {
    const d = await deriveWith(assetId, address(this.env.SAS_CREDENTIAL!), address(this.env.SAS_SCHEMA!));
    const { value } = await createSolanaRpc(this.rpc).getAccountInfo(d.attestation, { encoding: "base64", commitment: "confirmed" }).send();
    if (!value || value.owner !== SAS_PROGRAM_ID) return null;
    const acc = decodeAttestationAccount(new Uint8Array(Buffer.from(value.data[0], "base64")));
    return toHex(decodeAttestationData(acc.data).evidence_root);
  }

  // --- steps -------------------------------------------------------------------

  async pass(): Promise<void> {
    say("[pass] clean evidence pack -> PASS -> attestation -> gate lets the caller through");
    const { pack_id, pack_secret, report } = await this.uploadAndRun("clean");
    expect(report.overall === "PASS", `clean pack: expected PASS, got ${report.overall}`);
    expect(report.checks_bitmap === 127, `clean pack: expected checks_bitmap 127, got ${report.checks_bitmap}`);
    const log = await this.publish(pack_id);
    expect(["create", "refresh", "unchanged"].includes(log.action), `PASS publish: expected create/refresh/unchanged, got ${log.action}`);
    const g = await this.gate(DEMO_ASSET_ID);
    expect(g.ok, `require_verified(${DEMO_ASSET_ID}) failed: ${!g.ok ? `${g.name ?? "?"} (${g.code ?? "?"}) ${g.message}` : ""}`);
    const ev = g.event;
    say(`  gate     require_verified(${DEMO_ASSET_ID}) OK  tx=${g.signature}`);
    say(`           Verified event: NAV ${fmtNav(ev.nav_total_minor, ev.nav_currency)}, tier ${ev.tier}, checks_bitmap ${ev.checks_bitmap}`);
    say(`           evidence_root ${ev.evidence_root}  expiry ${new Date(Number(ev.expiry) * 1000).toISOString()}`);
    expect(ev.evidence_root === report.evidence_root, `event evidence_root ${ev.evidence_root} != report ${report.evidence_root}`);
    expect(ev.inputs_hash === report.inputs_hash, "event inputs_hash != report");
    expect(ev.nav_total_minor === BigInt(report.nav.total_minor), "event NAV != report NAV");
    expect(ev.tier === report.tier && ev.checks_bitmap === report.checks_bitmap, "event tier/bitmap != report");
    expect(ev.attestation === log.attestation, "event attestation != published attestation");
    this.state.clean = { pack_id, pack_secret, evidence_root: report.evidence_root };
    saveState(this.state);
    say("  => PASS: attested on-chain and accepted by the gate");
  }

  async tamper(): Promise<void> {
    say("[tamper] same asset, owner name changed in the appraisal -> FAIL C02 -> attestation revoked -> gate refuses");
    const before = await this.attestedRoot(DEMO_ASSET_ID);
    const { pack_id, report } = await this.uploadAndRun("tampered_owner");
    expect(report.overall === "FAIL", `tampered pack: expected FAIL, got ${report.overall}`);
    const c02 = report.checks.find((c) => c.id === "C02");
    expect(c02 && c02.status !== "verified", `tampered pack: expected C02 to fail, got ${c02?.status}`);
    say(`           C02 ${c02.status}: ${c02.detail}`);
    const log = await this.publish(pack_id);
    const want = before ? "revoke" : "noop";
    expect(log.action === want, `FAIL publish: expected ${want}, got ${log.action}`);
    expect((await this.attestedRoot(DEMO_ASSET_ID)) === null, "attestation still exists after revoke");
    const g = await this.gate(DEMO_ASSET_ID);
    expect(!g.ok, `require_verified(${DEMO_ASSET_ID}) unexpectedly succeeded after revoke`);
    expect(g.code === 6000, `require_verified: expected AttestationMissing (6000), got ${g.name ?? "?"} (${g.code ?? "no code"}): ${g.message}`);
    say(`  gate     require_verified(${DEMO_ASSET_ID}) REFUSED: ${g.name} (${g.code})`);
    say("  => FAIL: the attestation is gone and the same call now fails");
  }

  /** Make sure a PASS attestation for the clean pack is live (re-publish or re-run pass). */
  async ensurePass(): Promise<{ pack_id: string; pack_secret: string; evidence_root: string }> {
    const clean = this.state.clean;
    if (!clean) {
      say("  (no clean pack yet: running pass first)");
      await this.pass();
      return this.state.clean!;
    }
    const root = await this.attestedRoot(DEMO_ASSET_ID);
    if (root === clean.evidence_root) return clean;
    say(`  (attestation ${root ? "differs" : "missing"}: re-publishing PASS for ${clean.pack_id})`);
    const log = await this.publish(clean.pack_id);
    expect(log.action === "create" || log.action === "refresh", `re-publish: expected create/refresh, got ${log.action}`);
    expect((await this.attestedRoot(DEMO_ASSET_ID)) === clean.evidence_root, "re-published attestation has the wrong evidence_root");
    return clean;
  }

  async proof(): Promise<void> {
    say("[proof] one record (C:C02 owner match) proven against the evidence_root read from the attestation");
    const clean = await this.ensurePass();
    const args = ["cli/bin/inquest-cli.mjs", "proof", "--pack", clean.pack_id, "--record", "C:C02", "--asset", DEMO_ASSET_ID, "--rpc", this.rpc];
    say(`  $ inquest-cli ${args.slice(1).join(" ")}`);
    const r = await run(process.execPath, args, childEnv(this.env));
    const line = r.out.trim().split("\n").at(-1) ?? "";
    say(`  ${line}`);
    expect(r.code === 0, `inquest-cli proof exited ${r.code}${r.err ? `: ${r.err.trim()}` : ""}`);
    const j = JSON.parse(line) as { verified?: boolean; expected_root?: string; root_source?: string };
    expect(j.verified === true && j.root_source === "attestation", "proof not verified against the attestation");
    expect(j.expected_root === clean.evidence_root, "proof checked against an unexpected root");
    say("  => PROOF: the record's Merkle path reaches the attested evidence_root");
  }

  async replay(): Promise<void> {
    say("[replay] auditor re-runs the pipeline from the documents + pack_secret and compares with the chain");
    const clean = await this.ensurePass();
    const args = ["inquest", "replay", "--pack", "fixtures/packs/clean", "--secret", clean.pack_secret, "--asset", DEMO_ASSET_ID, "--source", "devnet"];
    say(`  $ pnpm ${args.join(" ").replace(clean.pack_secret, "<pack_secret>")}   (RPC_URL=${this.rpc})`);
    const r = await run("pnpm", ["--silent", ...args], { ...childEnv(this.env), INIT_CWD: REPO_ROOT });
    for (const l of r.out.trimEnd().split("\n")) say(`  | ${l}`);
    expect(r.code === 0, `replay exited ${r.code}${r.err ? `: ${r.err.trim()}` : ""}`);
    expect(/RESULT: MATCH/.test(r.out), "replay did not report MATCH");
    say("  => REPLAY: every attested field reproduced locally");
  }
}

async function main(): Promise<number> {
  const parsed = parseDemoArgs(process.argv.slice(2));
  if ("help" in parsed) {
    say(DEMO_USAGE);
    return 0;
  }
  const demo = new Demo(readEnvFile(PATHS.env));
  say(`INQUEST local demo  rpc ${demo.rpc}  api ${demo.api}  signer ${demo.signer.kind}  pipeline ${demo.env.ENCLAVE_URL ? "enclave (sealed storage)" : "evidence API"}`);
  say();
  const done: DemoStep[] = [];
  for (const s of parsed.steps) {
    await demo[s]();
    done.push(s);
    say();
  }
  say(`ALL GOOD: ${done.join(", ")}`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (e) {
  if (e instanceof UsageError) process.stderr.write(`local:demo: ${e.message}\n${DEMO_USAGE}\n`);
  else process.stderr.write(`\nDEMO FAILED: ${(e as Error).message}\n`);
  process.exitCode = 1;
}

