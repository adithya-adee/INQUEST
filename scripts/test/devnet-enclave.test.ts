// devnet:setup --enclave-url / --publisher-mode and devnet:demo in enclave mode, without a network:
// the setup plan executed against the real SAS + gate binaries in LiteSVM (fresh switch from the
// live publisher-mode state, idempotent re-run, measurement change, new key, expiry, switch back),
// the demo's republish of a publisher-signed attestation by the enclave, and the pure pieces
// (diagnosis, funding, .devnet/env, .devnet/enclave-secrets, enclave env, /publish probe, links, args).
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKeyPairSignerFromPrivateKeyBytes, lamports, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { FailedTransactionMetadata, LiteSVM, type TransactionMetadata } from "litesvm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  GATE_PROGRAM_ID,
  SAS_PROGRAM_ID,
  buildSignedTransaction,
  configPda,
  decodeAttestationAccount,
  deriveWith,
  parseReport,
  planSetup,
  reconcile,
  toHex,
  type ChainClient,
} from "@inquest/publisher";
import { extractCustomErrorCode } from "@inquest/cli";
import {
  ENCLAVE_RENEW_SECS,
  MIN_ENCLAVE_LAMPORTS,
  PUBLIC_SIMULATOR_PUBKEY,
  TRANSIENT_PUBLISH_RE,
  credentialSigners,
  decodeEnclaveRecord,
  describeTrustRoot,
  diagnoseEnclave,
  enclaveEnv,
  enclaveFundingProblem,
  enclaveSetupTxs,
  ensureEnclaveSecrets,
  planEnclaveSetup,
  publishProbeProblem,
  readEnclaveRecord,
  staleCandidates,
  type CurrentEnclave,
  type EnclavePlanInput,
  type RecordedEnclave,
} from "../devnet/enclave.js";
import { decideConfig, type WantConfig } from "../devnet/setup-plan.js";
import { DEVNET_ENCLAVE_ENV_KEYS, formatDevnetEnv, isEnclaveEnv, readDevnetEnv } from "../devnet/env.js";
import { renderLinksMd, type LinksData } from "../devnet/links.js";
import { UsageError, parseDevnetArgs } from "../devnet/args.js";
import { enclavePda, gateIx, initConfigIx, requireVerifiedWithEnclaveIx, setEnclavePolicyIx } from "../local/gate-ix.js";
import { setUpgradeAuthority } from "./upgradeable-svm.js";
import { PATHS } from "../local/paths.js";
import { GATE_POLICY } from "../local/policy.js";

const REPORT = parseReport(JSON.parse(readFileSync(new URL("../../fixtures/report_pass.json", import.meta.url), "utf8")));
const ASSET = REPORT.asset_id;
const FAIL = parseReport({ schema_version: "inquest-report-v1", pack_id: "pk_fixture", asset_id: ASSET, overall: "FAIL" });
const M1 = Uint8Array.from({ length: 48 }, (_, i) => i + 7);
const M2 = Uint8Array.from({ length: 48 }, (_, i) => 200 - i);
const DOC = new Uint8Array(32).fill(0x5a);
const ROOT_FP = "sha256:" + "ab".repeat(32);
const CODE = "0464c83d0464c83d0464c83d0464c83d0464c83d";
const key = (b: number) => createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(b));
const haveBinaries = existsSync(PATHS.sasSo) && existsSync(PATHS.gateSo);

function current(pubkey: Address, measurement: Uint8Array = M1, over: Partial<CurrentEnclave> = {}): CurrentEnclave {
  return {
    pubkey,
    platform: 5,
    measurement: toHex(measurement),
    docHash: toHex(DOC),
    codeHash: CODE,
    trustRootFingerprint: ROOT_FP,
    trustRootName: "INQUEST local dev root",
    ...over,
  };
}

describe.skipIf(!haveBinaries)("devnet enclave setup in LiteSVM (real SAS + gate binaries)", () => {
  let svm: LiteSVM;
  let admin: KeyPairSigner, publisher: KeyPairSigner, enclave: KeyPairSigner, enclave2: KeyPairSigner, caller: KeyPairSigner;
  let sas: Awaited<ReturnType<typeof planSetup>>;
  let config: Address;
  let now: bigint;

  const acct = (a: Address) => {
    const x = svm.getAccount(a);
    return x.exists && x.lamports > 0n ? { owner: x.programAddress, data: new Uint8Array(x.data) } : null;
  };
  const send = async (ixs: readonly Instruction[], payer: KeyPairSigner): Promise<TransactionMetadata | FailedTransactionMetadata> => {
    const tx = await buildSignedTransaction(ixs, payer, [], { blockhash: svm.latestBlockhash(), lastValidBlockHeight: 1_000_000n });
    const res = svm.sendTransaction(tx);
    svm.expireBlockhash();
    return res;
  };
  const sendOk = async (ixs: readonly Instruction[], payer: KeyPairSigner) => {
    const res = await send(ixs, payer);
    if (res instanceof FailedTransactionMetadata) throw new Error(res.meta().logs().join("\n"));
    return res;
  };
  const chain = (payer: KeyPairSigner): ChainClient => ({
    getAccount: async (a) => acct(a),
    send: async (ixs) => toHex((await sendOk(ixs, payer)).signature()),
  });
  const wantFor = (signer: Address, measurement?: Uint8Array): WantConfig => ({
    admin: admin.address,
    credential: sas.credential,
    schema: sas.schema,
    expectedSigner: signer,
    maxTier: GATE_POLICY.maxTier,
    requiredBitmap: GATE_POLICY.requiredBitmap,
    maxAgeSecs: GATE_POLICY.maxAgeSecs,
    ...(measurement ? { enclave: { measurement } } : {}),
  });
  /** What devnet:setup --enclave-url reads from the chain, planned and (optionally) sent. */
  const runSetup = async (cur: CurrentEnclave, measurement: Uint8Array, opts: { rotate?: boolean; recorded?: RecordedEnclave; send?: boolean; allowPublicKey?: boolean } = {}) => {
    const signers = credentialSigners(acct(sas.credential));
    const recorded = opts.recorded ?? {};
    const stale = staleCandidates(signers, recorded, publisher.address, cur.pubkey);
    const staleRecords = await Promise.all(stale.map(async (pk) => ({ pubkey: pk, record: readEnclaveRecord(acct(await enclavePda(pk))) })));
    const want = wantFor(cur.pubkey, measurement);
    const input: EnclavePlanInput = {
      current: cur,
      publisher: publisher.address,
      credentialSigners: signers,
      record: readEnclaveRecord(acct(await enclavePda(cur.pubkey))),
      staleRecords,
      config: decideConfig(acct(config), want),
      recorded,
      now,
      rotate: opts.rotate ?? false,
      allowPublicKey: opts.allowPublicKey ?? false,
    };
    const plan = planEnclaveSetup(input);
    const txs = await enclaveSetupTxs(plan, {
      admin: admin.address,
      config,
      credential: sas.credential,
      configExists: acct(config) !== null,
      want,
      current: cur,
      measurement,
      docHash: DOC,
      now,
    });
    if (opts.send !== false && !plan.blockers.length) {
      if (txs.signers) await sendOk([txs.signers], admin);
      if (txs.gate.length) await sendOk(txs.gate, admin);
    }
    return { plan, txs, want };
  };
  const gateCall = async (enclaveRecord?: Address) => {
    const d = await deriveWith(ASSET, sas.credential, sas.schema);
    return send([requireVerifiedWithEnclaveIx({ assetId: ASSET, config, attestation: d.attestation, ...(enclaveRecord ? { enclaveRecord } : {}) })], caller);
  };
  const errCode = (r: TransactionMetadata | FailedTransactionMetadata) =>
    r instanceof FailedTransactionMetadata ? extractCustomErrorCode(r.meta().logs().join("\n")) : undefined;
  const attestationSigner = async () => {
    const a = acct((await deriveWith(ASSET, sas.credential, sas.schema)).attestation);
    return a ? decodeAttestationAccount(a.data).signer : null;
  };

  beforeAll(async () => {
    svm = new LiteSVM();
    svm.addProgramFromFile(SAS_PROGRAM_ID, PATHS.sasSo);
    svm.addProgramFromFile(GATE_PROGRAM_ID, PATHS.gateSo);
    now = BigInt(REPORT.overall === "PASS" ? REPORT.as_of : 0) + 3600n;
    const clock = svm.getClock();
    clock.unixTimestamp = now;
    svm.setClock(clock);
    [admin, publisher, enclave, enclave2, caller] = await Promise.all([key(0x11), key(0x22), key(0x33), key(0x66), key(0x44)]);
    for (const k of [admin, publisher, enclave, enclave2, caller]) svm.airdrop(k.address, lamports(10_000_000_000n));
    await setUpgradeAuthority(svm, GATE_PROGRAM_ID, admin.address);
    sas = await planSetup(admin.address, publisher.address);
    config = await configPda();
    // Today's devnet state: publisher-mode setup + a live publisher-signed PASS attestation.
    await sendOk([sas.credentialIx], admin);
    await sendOk([sas.schemaIx], admin);
    await sendOk([await initConfigIx({ ...wantFor(publisher.address), config })], admin);
    expect((await reconcile(REPORT, { credential: sas.credential, schema: sas.schema, publisher: publisher.address }, chain(publisher))).action).toBe("create");
    expect(await attestationSigner()).toBe(publisher.address);
  });

  it("fresh: signers + register_enclave + update_config + set_enclave_policy(1) in one gate tx", async () => {
    const { plan, txs, want } = await runSetup(current(enclave.address), M1);
    expect(plan.blockers).toEqual([]);
    expect(plan.steps.map((s) => s.kind)).toEqual(["signers", "register", "config", "policy"]);
    expect(txs.gate).toHaveLength(3);
    expect(credentialSigners(acct(sas.credential))).toEqual([publisher.address, enclave.address]);
    expect(decideConfig(acct(config), want)).toEqual({ action: "exists" });
    const rec = decodeEnclaveRecord(acct(await enclavePda(enclave.address))!.data);
    expect(rec).toMatchObject({ pubkey: enclave.address, platform: 5, measurement: toHex(M1), docHash: toHex(DOC) });
    expect(rec.expiresAt - now).toBe(30n * 86_400n);
  });

  it("idempotent: a second run plans nothing and sends nothing", async () => {
    const { plan, txs } = await runSetup(current(enclave.address, M1, { docHash: "00".repeat(32) }), M1, { recorded: { pubkey: enclave.address, measurement: toHex(M1), codeHash: CODE, trustRootFingerprint: ROOT_FP } });
    expect(plan.blockers).toEqual([]);
    expect(plan.steps).toEqual([]);
    expect(txs.signers).toBeUndefined();
    expect(txs.gate).toEqual([]);
    expect(plan.notes.join("\n")).toMatch(/EnclaveRecord exists with this measurement.*skipped/);
    expect(plan.notes.join("\n")).toMatch(/doc_hash is an earlier quote/);
  });

  it("demo: the publisher-signed attestation is refused in mode 1; the enclave's refresh replaces it", async () => {
    const record = await enclavePda(enclave.address);
    expect(errCode(await gateCall(record))).toBe(6002); // UntrustedIssuer: signer is the publisher
    // The enclave closes the publisher's attestation (both are authorized signers) and re-creates it.
    const res = await reconcile(REPORT, { credential: sas.credential, schema: sas.schema, publisher: enclave.address }, chain(enclave));
    expect(res.action).toBe("refresh");
    expect(await attestationSigner()).toBe(enclave.address);
    expect(await gateCall(record)).not.toBeInstanceOf(FailedTransactionMetadata);
    expect(errCode(await gateCall())).toBe(6012); // without remaining_accounts[0]: EnclaveNotRegistered
    // tamper: revoke by the enclave -> AttestationMissing
    expect((await reconcile(FAIL, { credential: sas.credential, schema: sas.schema, publisher: enclave.address }, chain(enclave))).action).toBe("revoke");
    expect(errCode(await gateCall(record))).toBe(6000);
    // proof/end state: re-published by the enclave, accepted again
    expect((await reconcile(REPORT, { credential: sas.credential, schema: sas.schema, publisher: enclave.address }, chain(enclave))).action).toBe("create");
    expect(await gateCall(record)).not.toBeInstanceOf(FailedTransactionMetadata);
  });

  it("measurement change: stops without --rotate (nothing sent); with --rotate revoke + register + policy in one tx", async () => {
    const recorded = { pubkey: enclave.address, measurement: toHex(M1), codeHash: CODE, trustRootFingerprint: ROOT_FP };
    const before = acct(config)!.data;
    const stopped = await runSetup(current(enclave.address, M2), M2, { recorded });
    expect(stopped.plan.blockers.join("\n")).toMatch(/measurement \(RTMR3\) changed/);
    expect(acct(config)!.data).toEqual(before);
    // The gate refuses the old record against a new policy only after the switch; until then the old enclave keeps working.
    expect(await gateCall(await enclavePda(enclave.address))).not.toBeInstanceOf(FailedTransactionMetadata);

    const { plan, want } = await runSetup(current(enclave.address, M2), M2, { recorded, rotate: true });
    expect(plan.steps.map((s) => s.kind)).toEqual(["revoke", "register", "policy"]);
    expect(decideConfig(acct(config), want)).toEqual({ action: "exists" });
    expect(decodeEnclaveRecord(acct(await enclavePda(enclave.address))!.data).measurement).toBe(toHex(M2));
    expect(await gateCall(await enclavePda(enclave.address))).not.toBeInstanceOf(FailedTransactionMetadata);
  });

  it("a policy measurement that no record matches fails as EnclaveMeasurementMismatch", async () => {
    await sendOk([setEnclavePolicyIx({ admin: admin.address, config, mode: 1, measurement: M1 })], admin);
    expect(errCode(await gateCall(await enclavePda(enclave.address)))).toBe(6013);
    const fixed = await runSetup(current(enclave.address, M2), M2, { recorded: { pubkey: enclave.address, measurement: toHex(M2), codeHash: CODE, trustRootFingerprint: ROOT_FP } });
    expect(fixed.plan.steps.map((s) => s.kind)).toEqual(["policy"]);
    expect(await gateCall(await enclavePda(enclave.address))).not.toBeInstanceOf(FailedTransactionMetadata);
  });

  it("new enclave key (appkeys lost): stops without --rotate; with --rotate replaces signer, revokes the old record", async () => {
    const recorded = { pubkey: enclave.address, measurement: toHex(M2), codeHash: CODE, trustRootFingerprint: ROOT_FP };
    const stopped = await runSetup(current(enclave2.address, M2), M2, { recorded });
    expect(stopped.plan.blockers.join("\n")).toMatch(/enclave pubkey changed.*ENCLAVE_APPKEYS/s);
    expect(stopped.plan.blockers.join("\n")).toMatch(new RegExp(`another enclave key ${enclave.address} is still registered`));

    const { plan, want } = await runSetup(current(enclave2.address, M2), M2, { recorded, rotate: true });
    expect(plan.steps.map((s) => s.kind)).toEqual(["signers", "revoke", "register", "config"]);
    expect(credentialSigners(acct(sas.credential))).toEqual([publisher.address, enclave2.address]);
    expect(acct(await enclavePda(enclave.address))).toBeNull();
    expect(decideConfig(acct(config), want)).toEqual({ action: "exists" });
    // The old key's attestation is now UntrustedIssuer; the new key's refresh is accepted.
    expect(errCode(await gateCall(await enclavePda(enclave2.address)))).toBe(6002);
    await reconcile(REPORT, { credential: sas.credential, schema: sas.schema, publisher: enclave2.address }, chain(enclave2));
    expect(await gateCall(await enclavePda(enclave2.address))).not.toBeInstanceOf(FailedTransactionMetadata);
  });

  it("an EnclaveRecord expiring within 7 days is renewed (revoke + register)", async () => {
    const recorded = { pubkey: enclave2.address, measurement: toHex(M2), codeHash: CODE, trustRootFingerprint: ROOT_FP };
    const rec = decodeEnclaveRecord(acct(await enclavePda(enclave2.address))!.data);
    const saved = now;
    now = rec.expiresAt - ENCLAVE_RENEW_SECS + 1n;
    const clock = svm.getClock();
    clock.unixTimestamp = now;
    svm.setClock(clock);
    const { plan } = await runSetup(current(enclave2.address, M2), M2, { recorded });
    expect(plan.steps.map((s) => s.kind)).toEqual(["revoke", "register"]);
    expect(decodeEnclaveRecord(acct(await enclavePda(enclave2.address))!.data).expiresAt).toBe(now + 30n * 86_400n);
    now = saved;
    clock.unixTimestamp = now;
    svm.setClock(clock);
  });

  it("--publisher-mode: update_config(expected_signer = publisher) + set_enclave_policy(0) restores mode 0", async () => {
    const want = wantFor(publisher.address);
    const d = decideConfig(acct(config), want);
    expect(d).toMatchObject({ action: "differs", enclaveOn: true, fieldsDiffer: true, policyDiffers: true, fixable: true });
    expect(d.action === "differs" && d.problems.join("\n")).toMatch(/--publisher-mode` switches back to mode 0/);
    await sendOk([
      gateIx("update_config", { admin: admin.address, config }, {
        credential: sas.credential, schema: sas.schema, expected_signer: publisher.address, max_tier: 3, required_bitmap: 127, max_age_secs: GATE_POLICY.maxAgeSecs,
      }),
      setEnclavePolicyIx({ admin: admin.address, config, mode: 0, measurement: new Uint8Array(48) }),
    ], admin);
    expect(decideConfig(acct(config), want)).toEqual({ action: "exists" });
    // The enclave-signed attestation is now untrusted; a publisher refresh is accepted without any remaining account.
    expect(errCode(await gateCall())).toBe(6002);
    expect((await reconcile(REPORT, { credential: sas.credential, schema: sas.schema, publisher: publisher.address }, chain(publisher))).action).toBe("refresh");
    expect(await gateCall()).not.toBeInstanceOf(FailedTransactionMetadata);
    // ...and --enclave-url switches back without re-registering (record + signer kept).
    const back = await runSetup(current(enclave2.address, M2), M2, { recorded: { pubkey: enclave2.address, measurement: toHex(M2), codeHash: CODE, trustRootFingerprint: ROOT_FP }, send: false });
    expect(back.plan.steps.map((s) => s.kind)).toEqual(["config", "policy"]);
  });

  it("from scratch (no Config yet): init_config precedes register_enclave in the same tx", async () => {
    const plan = planEnclaveSetup({
      current: current(enclave.address),
      publisher: publisher.address,
      credentialSigners: null,
      record: null,
      staleRecords: [],
      config: { action: "create" },
      recorded: {},
      now,
      rotate: false,
      allowPublicKey: false,
    });
    expect(plan.steps.map((s) => s.kind)).toEqual(["signers", "register", "config", "policy"]);
    const txs = await enclaveSetupTxs(plan, { admin: admin.address, config, credential: sas.credential, configExists: false, want: wantFor(enclave.address, M1), current: current(enclave.address), measurement: M1, docHash: DOC, now });
    expect(txs.labels[0]).toMatch(/register_enclave/);
    expect(txs.gate[0]!.data!.subarray(0, 8)).toEqual((await initConfigIx({ ...wantFor(enclave.address), config })).data!.subarray(0, 8));
  });
});

// --- pure pieces --------------------------------------------------------------------------------

const A = "Enc1aveAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" as Address;
const P = "Pub1111111111111111111111111111111111111111" as Address;
const base = (over: Partial<EnclavePlanInput> = {}): EnclavePlanInput => ({
  current: current(A),
  publisher: P,
  credentialSigners: [P],
  record: null,
  staleRecords: [],
  config: { action: "exists" },
  recorded: {},
  now: 1_000n,
  rotate: false,
  allowPublicKey: false,
  ...over,
});

describe("enclave setup checks (pure)", () => {
  it("public simulator key: refused, unless --allow-public-simulator-key (rehearsal)", () => {
    expect(planEnclaveSetup(base({ current: current(PUBLIC_SIMULATOR_PUBKEY as Address) })).blockers.join()).toMatch(/PUBLIC upstream simulator app keys/);
    expect(planEnclaveSetup(base({ current: current(PUBLIC_SIMULATOR_PUBKEY as Address), allowPublicKey: true })).blockers).toEqual([]);
  });
  it("enclave key = publisher key: refused", () => {
    expect(planEnclaveSetup(base({ current: current(P) })).blockers.join()).toMatch(/equals PUBLISHER_KEYPAIR/);
    expect(planEnclaveSetup(base()).blockers).toEqual([]);
  });
  it("unreadable EnclaveRecord or foreign config admin: refused", () => {
    expect(planEnclaveSetup(base({ record: { invalid: "owned by x" } })).blockers.join()).toMatch(/cannot be read/);
    expect(planEnclaveSetup(base({ config: { action: "differs", fixable: false, fieldsDiffer: true, policyDiffers: false, problems: ["admin is X"] } })).blockers.join()).toMatch(/admin is not ADMIN_KEYPAIR/);
  });

  it("diagnose names each change and its cause; no recorded values -> nothing to report", () => {
    const rec: RecordedEnclave = { pubkey: P, measurement: toHex(M2), codeHash: "1".repeat(40), trustRootFingerprint: "sha256:00" };
    const d = diagnoseEnclave(rec, current(A)).join("\n");
    expect(d).toMatch(/enclave pubkey changed.*ENCLAVE_APPKEYS/);
    expect(d).toMatch(/trust root changed.*ENCLAVE_DEV_PKI_DIR/);
    expect(d).toMatch(/code_hash changed.*INQUEST_CODE_HASH/);
    expect(d).toMatch(/measurement \(RTMR3\) changed/);
    expect(diagnoseEnclave({}, current(A))).toEqual([]);
    expect(diagnoseEnclave({ pubkey: A, measurement: toHex(M1), codeHash: CODE, trustRootFingerprint: ROOT_FP }, current(A))).toEqual([]);
  });
  it("code_hash change alone: blocked without --rotate, re-register with it", () => {
    const record = { version: 1, pubkey: A, platform: 5, measurement: toHex(M1), docHash: toHex(DOC), registeredAt: 0n, expiresAt: 10_000_000n };
    const recorded = { pubkey: A, measurement: toHex(M1), codeHash: "2".repeat(40), trustRootFingerprint: ROOT_FP };
    expect(planEnclaveSetup(base({ record, recorded, credentialSigners: [P, A] })).blockers.join()).toMatch(/code_hash changed/);
    expect(planEnclaveSetup(base({ record, recorded, credentialSigners: [P, A], rotate: true })).steps.map((s) => s.kind)).toEqual(["revoke", "register"]);
  });

  it("funding: below the minimum -> STOP with a solana transfer placeholder command; enough -> fine", () => {
    const p = enclaveFundingProblem(A, MIN_ENCLAVE_LAMPORTS - 1n, true)!;
    expect(p).toMatch(new RegExp(`solana transfer ${A} 0.1 --from <FUNDER_KEYPAIR> --allow-unfunded-recipient --url devnet`));
    expect(p).not.toMatch(/\.config|\.json/);
    expect(enclaveFundingProblem(A, 0n, false)).toMatch(/--url <your RPC URL>/);
    expect(enclaveFundingProblem(A, MIN_ENCLAVE_LAMPORTS, true)).toBeNull();
  });

  it("/publish probe: 400 = live with our token; 401/503 say to restart with pnpm devnet:enclave", () => {
    expect(publishProbeProblem(400)).toBeNull();
    expect(publishProbeProblem(401)).toMatch(/another ENCLAVE_PUBLISH_TOKEN.*devnet:enclave/);
    expect(publishProbeProblem(503)).toMatch(/no ENCLAVE_PUBLISH_TOKEN/);
    expect(publishProbeProblem(500)).toMatch(/unexpected/);
  });

  it("transient enclave publish errors are retried, program errors are not", () => {
    const re = TRANSIENT_PUBLISH_RE;
    expect(re.test("enclave /publish returned 502: RPC send/confirm timed out after 60000 ms")).toBe(true);
    expect(re.test("enclave /publish returned 502: HTTP 429 Too Many Requests")).toBe(true);
    expect(re.test("custom program error: 0x3")).toBe(false);
  });

  it("trust root wording is honest about the local dev root", () => {
    expect(describeTrustRoot("INQUEST local dev root", ROOT_FP)).toMatch(/local dev root, not Intel/);
    expect(describeTrustRoot("Intel SGX Root CA", ROOT_FP)).not.toMatch(/dev root/);
  });

  it("EnclaveRecord decoding refuses the wrong size", () => {
    expect(() => decodeEnclaveRecord(new Uint8Array(100))).toThrow(/139/);
    expect(readEnclaveRecord({ owner: SAS_PROGRAM_ID, data: new Uint8Array(139) })).toEqual({ invalid: expect.stringMatching(/not the gate/) });
    expect(readEnclaveRecord(null)).toBeNull();
  });
});

const ENV_BASE = {
  RPC_URL: "https://api.devnet.solana.com",
  CLUSTER_GENESIS: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  SAS_PROGRAM_ID: "s",
  GATE_PROGRAM_ID: "g",
  SAS_CREDENTIAL: "c",
  SAS_SCHEMA: "sc",
  GATE_CONFIG: "cfg",
  ADMIN_KEYPAIR: "/k/admin.json",
  PUBLISHER_KEYPAIR: "/k/publisher.json",
  CALLER_KEYPAIR: "/k/caller.json",
};
const ENV_ENCLAVE = {
  INQUEST_SIGNER: "enclave",
  ENCLAVE_URL: "http://127.0.0.1:8787",
  ENCLAVE_PUBKEY: A,
  ENCLAVE_RECORD: "rec",
  ENCLAVE_MEASUREMENT: toHex(M1),
  ENCLAVE_TRUST_ROOT_FINGERPRINT: ROOT_FP,
  INQUEST_CODE_HASH: CODE,
  ENCLAVE_DATA_DIR: "/repo/.devnet/enclave-data",
};

describe(".devnet/env and .devnet/enclave-secrets", () => {
  it("enclave mode writes every enclave key and still no secret", () => {
    const text = formatDevnetEnv({ ...ENV_BASE, ...ENV_ENCLAVE });
    for (const k of DEVNET_ENCLAVE_ENV_KEYS) expect(text).toMatch(new RegExp(`^${k}=`, "m"));
    expect(text).not.toMatch(/API_KEY|PUBLISH_TOKEN=|PACK_SECRET/);
    const dir = mkdtempSync(join(tmpdir(), "inquest-devnet-enclave-env-"));
    writeFileSync(join(dir, "env"), text);
    const env = readDevnetEnv(join(dir, "env"));
    expect(isEnclaveEnv(env)).toBe(true);
    expect(env.ENCLAVE_MEASUREMENT).toBe(toHex(M1));
  });
  it("refuses a partial enclave block, and enclave keys without INQUEST_SIGNER=enclave", () => {
    expect(() => formatDevnetEnv({ ...ENV_BASE, ...ENV_ENCLAVE, ENCLAVE_RECORD: "" })).toThrow(/needs ENCLAVE_RECORD/);
    expect(() => formatDevnetEnv({ ...ENV_BASE, ENCLAVE_URL: "http://x" })).toThrow(/INQUEST_SIGNER=enclave/);
    const dir = mkdtempSync(join(tmpdir(), "inquest-devnet-enclave-env-"));
    writeFileSync(join(dir, "env"), formatDevnetEnv(ENV_BASE).replace(/\n$/, "\nINQUEST_SIGNER=enclave\n"));
    expect(() => readDevnetEnv(join(dir, "env"))).toThrow(/missing ENCLAVE_URL/);
    // publisher mode: no enclave keys at all
    expect(formatDevnetEnv(ENV_BASE)).not.toMatch(/ENCLAVE_|INQUEST_SIGNER/);
  });

  it("secrets: created once with mode 0600, kept on later runs, refilled if incomplete", () => {
    const dir = mkdtempSync(join(tmpdir(), "inquest-devnet-secrets-"));
    const path = join(dir, "enclave-secrets");
    let n = 0;
    const rnd = (k: number) => Buffer.alloc(k, ++n);
    const first = ensureEnclaveSecrets(path, rnd);
    expect(first.created).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(first.env.ENCLAVE_PUBLISH_TOKEN).toMatch(/^[0-9a-f]{48}$/);
    expect(first.env.API_KEY).not.toBe(first.env.ENCLAVE_PUBLISH_TOKEN);
    const again = ensureEnclaveSecrets(path, rnd);
    expect(again).toEqual({ env: first.env, created: false });
    writeFileSync(path, `ENCLAVE_PUBLISH_TOKEN=${first.env.ENCLAVE_PUBLISH_TOKEN}\n`);
    const refill = ensureEnclaveSecrets(path, rnd);
    expect(refill.created).toBe(true);
    expect(refill.env.ENCLAVE_PUBLISH_TOKEN).toBe(first.env.ENCLAVE_PUBLISH_TOKEN);
    expect(refill.env.API_KEY).toMatch(/^[0-9a-f]{48}$/);
  });

  it("pnpm devnet:enclave env: only what the enclave reads; no key paths", () => {
    const env = enclaveEnv(
      { ...ENV_BASE, ...ENV_ENCLAVE },
      { ENCLAVE_PUBLISH_TOKEN: "t".repeat(20), API_KEY: "k".repeat(20) },
      { PATH: "/bin", HOME: "/h", RPC_WS_URL: "ws://127.0.0.1:18900", ADMIN_KEYPAIR: "/k/admin.json", ENCLAVE_PORT: "8797" },
      CODE,
      "/fallback",
    );
    expect(env).toEqual({
      PATH: "/bin",
      HOME: "/h",
      RPC_URL: ENV_BASE.RPC_URL,
      SAS_CREDENTIAL: "c",
      SAS_SCHEMA: "sc",
      GATE_PROGRAM_ID: "g",
      ENCLAVE_PUBLISH_TOKEN: "t".repeat(20),
      API_KEY: "k".repeat(20),
      ENCLAVE_DATA_DIR: ENV_ENCLAVE.ENCLAVE_DATA_DIR,
      INQUEST_CODE_HASH: CODE,
      DSTACK_SIMULATOR_ENDPOINT: "http://127.0.0.1:8090",
      RPC_WS_URL: "ws://127.0.0.1:18900",
      ENCLAVE_PORT: "8797",
    });
    expect(enclaveEnv(ENV_BASE, { ENCLAVE_PUBLISH_TOKEN: "t", API_KEY: "k" }, {}, CODE, "/fallback").ENCLAVE_DATA_DIR).toBe("/fallback");
  });
});

describe("links.md in enclave mode", () => {
  it("says the attestations were signed inside the enclave (local dstack simulator, dev root)", () => {
    const d: LinksData = {
      cluster: { kind: "devnet", genesis: ENV_BASE.CLUSTER_GENESIS },
      rpcUrl: ENV_BASE.RPC_URL,
      generatedAt: "2026-11-29T00:00:00.000Z",
      codeHash: CODE,
      assetId: ASSET,
      addresses: { gate: GATE_PROGRAM_ID, sas: SAS_PROGRAM_ID, credential: "c", schema: "s", config: "cfg", attestation: "att", admin: "adm", publisher: P },
      signer: { kind: "enclave", pubkey: A, record: "rec", measurement: toHex(M1), trustRoot: describeTrustRoot("INQUEST local dev root", ROOT_FP), devRoot: true },
      setupTxs: [],
      demoTxs: [{ label: "PASS attestation published (refresh, enclave)", sig: "5".repeat(88) }],
    };
    const md = renderLinksMd(d);
    expect(md).toMatch(/signed inside the enclave \(local dstack simulator, dev root\)/);
    expect(md).toMatch(/Enclave signer \(authorized signer, `expected_signer`\)/);
    expect(md).toMatch(/EnclaveRecord/);
    expect(md).toMatch(/not accepted by the gate in enclave mode 1/);
    expect(md).toMatch(/proves the flow, not hardware/);
    const pub = renderLinksMd({ ...d, signer: { kind: "publisher" } });
    expect(pub).toMatch(/signed with the publisher key \(enclave mode 0\)/);
    expect(pub).not.toMatch(/EnclaveRecord/);
  });
});

describe("devnet args: enclave mode", () => {
  it("--enclave-url (or ENCLAVE_URL) selects enclave mode for setup", () => {
    expect(parseDevnetArgs(["setup", "--enclave-url", "http://127.0.0.1:8787", "--rotate", "--trust-roots", "/r.pem"])).toMatchObject({
      enclaveUrl: "http://127.0.0.1:8787",
      rotate: true,
      trustRoots: "/r.pem",
    });
    expect(parseDevnetArgs(["setup"], { ENCLAVE_URL: "http://127.0.0.1:8787" })).toMatchObject({ enclaveUrl: "http://127.0.0.1:8787" });
    expect(parseDevnetArgs(["setup", "--publisher-mode"])).toMatchObject({ publisherMode: true });
    expect(parseDevnetArgs(["setup"])).not.toHaveProperty("enclaveUrl");
    // the demo reads its mode from .devnet/env, never from ENCLAVE_URL in the shell
    expect(parseDevnetArgs(["demo"], { ENCLAVE_URL: "http://127.0.0.1:8787" })).not.toHaveProperty("enclaveUrl");
  });
  it("refuses contradictions and misplaced flags", () => {
    expect(() => parseDevnetArgs(["setup", "--publisher-mode", "--enclave-url", "http://x"])).toThrow(/opposites/);
    expect(() => parseDevnetArgs(["setup", "--publisher-mode"], { ENCLAVE_URL: "http://x" })).toThrow(/unset it/);
    expect(() => parseDevnetArgs(["setup", "--rotate"])).toThrow(/needs --enclave-url/);
    expect(() => parseDevnetArgs(["demo", "--rotate"])).toThrow(/only applies to setup/);
    expect(() => parseDevnetArgs(["setup", "--enclave-url", "ftp://x"])).toThrow(/http/);
    expect(() => parseDevnetArgs(["setup", "--enclave-url", "http://x", "--expect-rtmr3", "abcd"])).toThrow(UsageError);
    expect(parseDevnetArgs(["setup", "--enclave-url", "http://x", "--expect-rtmr3", "0x" + "AB".repeat(48)])).toMatchObject({ expectRtmr3: "ab".repeat(48) });
  });
});
