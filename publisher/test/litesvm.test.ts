// Integration: the real devnet SAS binary in LiteSVM, driven by the same
// instruction builders, transaction assembly and reconcile executor the
// publisher uses on devnet. Test-only keys from fixed seeds.
import { existsSync } from "node:fs";
import { lamports, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  SAS_PROGRAM_ID,
  buildSignedTransaction,
  createCredentialIx,
  createSchemaIx,
  credentialAddress,
  decodeAttestationAccount,
  parseReport,
  reconcile,
  schemaAddress,
  toHex,
  type ChainClient,
  type PublisherContext,
} from "../src/index.js";
import { A, SAS_SO, V, fixtureReport, testKeys } from "./fixture.js";

function send(svm: LiteSVM, ixs: readonly Instruction[], payer: KeyPairSigner, signers: KeyPairSigner[] = []) {
  return buildSignedTransaction(ixs, payer, signers, {
    blockhash: svm.latestBlockhash(),
    lastValidBlockHeight: 1_000_000n,
  }).then((tx) => {
    const res = svm.sendTransaction(tx);
    svm.expireBlockhash();
    if (res instanceof FailedTransactionMetadata) throw new Error(`tx failed: ${res.toString()}\n${res.meta().logs().join("\n")}`);
    return res;
  });
}

function svmChain(svm: LiteSVM, publisher: KeyPairSigner): ChainClient & { txs: number } {
  const c = {
    txs: 0,
    async getAccount(address: Address) {
      const a = svm.getAccount(address);
      if (!a.exists || a.lamports === 0n) return null;
      return { owner: a.programAddress, data: new Uint8Array(a.data) };
    },
    async send(ixs: readonly Instruction[]) {
      const meta = await send(svm, ixs, publisher);
      c.txs += 1;
      return toHex(meta.signature());
    },
  };
  return c;
}

describe.skipIf(!existsSync(SAS_SO))("LiteSVM + real SAS binary", () => {
  let svm: LiteSVM;
  let admin: KeyPairSigner;
  let publisher: KeyPairSigner;
  let ctx: PublisherContext;
  const att = A(V.derivation.attestation);

  beforeAll(async () => {
    ({ admin, publisher } = await testKeys());
    svm = new LiteSVM();
    svm.addProgramFromFile(SAS_PROGRAM_ID, SAS_SO);
    const clock = svm.getClock();
    clock.unixTimestamp = BigInt(V.fields.as_of);
    svm.setClock(clock);
    svm.airdrop(admin.address, lamports(10_000_000_000n));
    svm.airdrop(publisher.address, lamports(10_000_000_000n));

    const credential = await credentialAddress(admin.address);
    const schema = await schemaAddress(credential);
    await send(svm, [createCredentialIx({ payer: admin.address, authority: admin.address, credential, signers: [publisher.address] })], admin);
    await send(svm, [createSchemaIx({ payer: admin.address, authority: admin.address, credential, schema })], admin);
    ctx = { credential, schema, publisher: publisher.address };
  });

  it("credential and schema exist at the fixture addresses", () => {
    expect(ctx.credential).toBe(V.derivation.credential);
    expect(ctx.schema).toBe(V.derivation.schema);
    expect(svm.getAccount(ctx.credential).exists).toBe(true);
    expect(svm.getAccount(ctx.schema).exists).toBe(true);
  });

  it("create -> unchanged -> refresh (close+create, one tx) -> revoke -> noop", async () => {
    const chain = svmChain(svm, publisher);

    const created = await reconcile(parseReport(fixtureReport()), ctx, chain);
    expect(created.action).toBe("create");
    const acc = svm.getAccount(att);
    expect(acc.exists && acc.programAddress).toBe(SAS_PROGRAM_ID);
    expect(acc.exists && toHex(acc.data)).toBe(V.account_hex);

    expect((await reconcile(parseReport(fixtureReport()), ctx, chain)).action).toBe("unchanged");
    expect(chain.txs).toBe(1);

    const updated = parseReport({ ...fixtureReport(), nav: { currency: "INR", total_minor: "1300000000" } });
    const refreshed = await reconcile(updated, ctx, chain);
    expect(refreshed.action).toBe("refresh");
    expect(refreshed.signatures).toHaveLength(1);
    expect(chain.txs).toBe(2);
    const after = svm.getAccount(att);
    if (!after.exists) throw new Error("attestation missing after refresh");
    const parsed = decodeAttestationAccount(new Uint8Array(after.data));
    expect(parsed.nonce).toBe(V.derivation.asset_pda);
    expect(parsed.signer).toBe(publisher.address);
    expect(parsed.expiry).toBe(BigInt(V.expiry));

    const fail = parseReport({ schema_version: "inquest-report-v1", asset_id: V.fields.asset_id, overall: "FAIL" });
    expect((await reconcile(fail, ctx, chain)).action).toBe("revoke");
    expect(await chain.getAccount(att)).toBeNull();
    expect((await reconcile(fail, ctx, chain)).action).toBe("noop");
    expect(chain.txs).toBe(3);

    // re-create after revoke at the same address
    expect((await reconcile(parseReport(fixtureReport()), ctx, chain)).action).toBe("create");
    const again = svm.getAccount(att);
    expect(again.exists && toHex(again.data)).toBe(V.account_hex);
  });
});
