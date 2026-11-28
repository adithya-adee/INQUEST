// The local-up instruction sequence against the real binaries in LiteSVM:
// SAS (devnet dump) + the built gate (target/deploy/inquest_gate.so).
// Covers both signer modes: local publisher key (mode 0) and enclave key (mode 1),
// i.e. ChangeAuthorizedSigners, init_config, register_enclave, set_enclave_policy.
import { existsSync, readFileSync } from "node:fs";
import {
  createKeyPairSignerFromPrivateKeyBytes,
  lamports,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { FailedTransactionMetadata, LiteSVM, TransactionMetadata } from "litesvm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  GATE_PROGRAM_ID,
  SAS_PROGRAM_ID,
  buildSignedTransaction,
  configPda,
  deriveWith,
  parseReport,
  planSetup,
  reconcile,
  toHex,
  type ChainClient,
} from "@inquest/publisher";
import { extractCustomErrorCode } from "@inquest/cli";
import {
  ENCLAVE_MODE_RECORD,
  enclavePda,
  findVerifiedEvent,
  initConfigIx,
  registerEnclaveIx,
  requireVerifiedWithEnclaveIx,
  setEnclavePolicyIx,
} from "../local/gate-ix.js";
import { changeAuthorizedSignersIx } from "../local/sas-signers.js";
import { setUpgradeAuthority } from "./upgradeable-svm.js";
import { PATHS } from "../local/paths.js";
import { GATE_POLICY } from "../local/policy.js";

const REPORT = parseReport(JSON.parse(readFileSync(new URL("../../fixtures/report_pass.json", import.meta.url), "utf8")));
const ASSET = REPORT.asset_id;
const MEASUREMENT = Uint8Array.from({ length: 48 }, (_, i) => i + 7);
const DOC_HASH = new Uint8Array(32).fill(0x5a);

async function send(svm: LiteSVM, ixs: readonly Instruction[], payer: KeyPairSigner): Promise<TransactionMetadata | FailedTransactionMetadata> {
  const tx = await buildSignedTransaction(ixs, payer, [], { blockhash: svm.latestBlockhash(), lastValidBlockHeight: 1_000_000n });
  const res = svm.sendTransaction(tx);
  svm.expireBlockhash();
  return res;
}
async function sendOk(svm: LiteSVM, ixs: readonly Instruction[], payer: KeyPairSigner): Promise<TransactionMetadata> {
  const res = await send(svm, ixs, payer);
  if (res instanceof FailedTransactionMetadata) throw new Error(`tx failed: ${res.toString()}\n${res.meta().logs().join("\n")}`);
  return res;
}
function svmChain(svm: LiteSVM, payer: KeyPairSigner): ChainClient {
  return {
    async getAccount(address: Address) {
      const a = svm.getAccount(address);
      return a.exists && a.lamports > 0n ? { owner: a.programAddress, data: new Uint8Array(a.data) } : null;
    },
    async send(ixs) {
      return toHex((await sendOk(svm, ixs, payer)).signature());
    },
  };
}

const key = (b: number) => createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(b));

async function boot(): Promise<{ svm: LiteSVM; admin: KeyPairSigner; publisher: KeyPairSigner; enclave: KeyPairSigner; caller: KeyPairSigner; now: bigint }> {
  const svm = new LiteSVM();
  svm.addProgramFromFile(SAS_PROGRAM_ID, PATHS.sasSo);
  svm.addProgramFromFile(GATE_PROGRAM_ID, PATHS.gateSo);
  const now = BigInt(REPORT.overall === "PASS" ? REPORT.as_of : 0) + 3600n;
  const clock = svm.getClock();
  clock.unixTimestamp = now;
  svm.setClock(clock);
  const [admin, publisher, enclave, caller] = await Promise.all([key(0x11), key(0x22), key(0x33), key(0x44)]);
  for (const k of [admin, publisher, enclave, caller]) svm.airdrop(k.address, lamports(10_000_000_000n));
  await setUpgradeAuthority(svm, GATE_PROGRAM_ID, admin.address);
  return { svm, admin, publisher, enclave, caller, now };
}

const haveBinaries = existsSync(PATHS.sasSo) && existsSync(PATHS.gateSo);

describe.skipIf(!haveBinaries)("local-up sequence in LiteSVM (real SAS + gate binaries)", () => {
  describe("local publisher signer (enclave mode 0)", () => {
    let ctx: Awaited<ReturnType<typeof boot>>;
    let sas: Awaited<ReturnType<typeof planSetup>>;
    let config: Address;

    beforeAll(async () => {
      ctx = await boot();
      sas = await planSetup(ctx.admin.address, ctx.publisher.address);
      config = await configPda();
      await sendOk(ctx.svm, [sas.credentialIx], ctx.admin);
      await sendOk(ctx.svm, [sas.schemaIx], ctx.admin);
      await sendOk(ctx.svm, [await initConfigIx({ admin: ctx.admin.address, config, credential: sas.credential, schema: sas.schema, expectedSigner: ctx.publisher.address, ...GATE_POLICY })], ctx.admin);
    });

    it("init_config writes the documented Config layout (§6)", () => {
      const acc = ctx.svm.getAccount(config);
      if (!acc.exists) throw new Error("config missing");
      const b = Buffer.from(acc.data);
      expect(acc.programAddress).toBe(GATE_PROGRAM_ID);
      expect(b.length).toBe(215);
      expect(b[8]).toBe(1); // version
      expect(b[138]).toBe(3);
      expect(b.readUInt32LE(139)).toBe(127);
      expect(b.readBigInt64LE(143)).toBe(90n * 86400n);
      expect(b[151]).toBe(0); // enclave_mode off
    });

    it("publish PASS -> require_verified emits Verified; revoke -> AttestationMissing", async () => {
      expect((await reconcile(REPORT, { credential: sas.credential, schema: sas.schema, publisher: ctx.publisher.address }, svmChain(ctx.svm, ctx.publisher))).action).toBe("create");
      const d = await deriveWith(ASSET, sas.credential, sas.schema);
      const ix = requireVerifiedWithEnclaveIx({ assetId: ASSET, config, attestation: d.attestation });
      const ok = await sendOk(ctx.svm, [ix], ctx.caller);
      const ev = findVerifiedEvent(ok.logs());
      expect(ev?.evidence_root).toBe(REPORT.overall === "PASS" ? REPORT.evidence_root : "");
      expect(ev?.tier).toBe(3);

      const fail = parseReport({ schema_version: "inquest-report-v1", pack_id: "pk_fixture", asset_id: ASSET, overall: "FAIL" });
      expect((await reconcile(fail, { credential: sas.credential, schema: sas.schema, publisher: ctx.publisher.address }, svmChain(ctx.svm, ctx.publisher))).action).toBe("revoke");
      const res = await send(ctx.svm, [ix], ctx.caller);
      expect(res).toBeInstanceOf(FailedTransactionMetadata);
      expect(extractCustomErrorCode((res as FailedTransactionMetadata).meta().logs().join("\n"))).toBe(6000);
    });
  });

  describe("enclave signer (enclave mode 1)", () => {
    let ctx: Awaited<ReturnType<typeof boot>>;
    let sas: Awaited<ReturnType<typeof planSetup>>;
    let config: Address;
    let record: Address;

    beforeAll(async () => {
      ctx = await boot();
      sas = await planSetup(ctx.admin.address, ctx.publisher.address);
      config = await configPda();
      record = await enclavePda(ctx.enclave.address);
      await sendOk(ctx.svm, [sas.credentialIx], ctx.admin);
      await sendOk(ctx.svm, [sas.schemaIx], ctx.admin);
      await sendOk(ctx.svm, [changeAuthorizedSignersIx({ payer: ctx.admin.address, authority: ctx.admin.address, credential: sas.credential, signers: [ctx.publisher.address, ctx.enclave.address] })], ctx.admin);
      await sendOk(ctx.svm, [await initConfigIx({ admin: ctx.admin.address, config, credential: sas.credential, schema: sas.schema, expectedSigner: ctx.enclave.address, ...GATE_POLICY })], ctx.admin);
      await sendOk(ctx.svm, [
        registerEnclaveIx({ admin: ctx.admin.address, config, enclave: record, pubkey: ctx.enclave.address, platform: 5, measurement: MEASUREMENT, docHash: DOC_HASH, expiresAt: ctx.now + 86_400n }),
        setEnclavePolicyIx({ admin: ctx.admin.address, config, mode: ENCLAVE_MODE_RECORD, measurement: MEASUREMENT }),
      ], ctx.admin);
    });

    it("ChangeAuthorizedSigners lets the enclave key attest; config is in mode 1", async () => {
      const acc = ctx.svm.getAccount(config);
      if (!acc.exists) throw new Error("config missing");
      expect(acc.data[151]).toBe(1);
      expect(toHex(acc.data.slice(152, 200))).toBe(toHex(MEASUREMENT));
      const rec = ctx.svm.getAccount(record);
      expect(rec.exists && rec.programAddress).toBe(GATE_PROGRAM_ID);
      expect(rec.exists && rec.data.length).toBe(139);
      const res = await reconcile(REPORT, { credential: sas.credential, schema: sas.schema, publisher: ctx.enclave.address }, svmChain(ctx.svm, ctx.enclave));
      expect(res.action).toBe("create");
    });

    it("require_verified passes with the EnclaveRecord and fails without it", async () => {
      const d = await deriveWith(ASSET, sas.credential, sas.schema);
      const withRecord = requireVerifiedWithEnclaveIx({ assetId: ASSET, config, attestation: d.attestation, enclaveRecord: record });
      expect(findVerifiedEvent((await sendOk(ctx.svm, [withRecord], ctx.caller)).logs())?.nav_total_minor).toBe(1_250_000_000n);
      const without = await send(ctx.svm, [requireVerifiedWithEnclaveIx({ assetId: ASSET, config, attestation: d.attestation })], ctx.caller);
      expect(without).toBeInstanceOf(FailedTransactionMetadata);
      expect(extractCustomErrorCode((without as FailedTransactionMetadata).meta().logs().join("\n"))).toBe(6012);
    });

    it("an attestation from the plain publisher key is refused as UntrustedIssuer", async () => {
      const fail = parseReport({ schema_version: "inquest-report-v1", pack_id: "pk_fixture", asset_id: ASSET, overall: "FAIL" });
      await reconcile(fail, { credential: sas.credential, schema: sas.schema, publisher: ctx.enclave.address }, svmChain(ctx.svm, ctx.enclave));
      await reconcile(REPORT, { credential: sas.credential, schema: sas.schema, publisher: ctx.publisher.address }, svmChain(ctx.svm, ctx.publisher));
      const d = await deriveWith(ASSET, sas.credential, sas.schema);
      const res = await send(ctx.svm, [requireVerifiedWithEnclaveIx({ assetId: ASSET, config, attestation: d.attestation, enclaveRecord: record })], ctx.caller);
      expect(res).toBeInstanceOf(FailedTransactionMetadata);
      expect(extractCustomErrorCode((res as FailedTransactionMetadata).meta().logs().join("\n"))).toBe(6002);
    });
  });
});
