import { describe, expect, it } from "vitest";
import { AccountRole, address } from "@solana/kit";
import { GATE_PROGRAM_ID, SYSTEM_PROGRAM_ID, configPda, fromHex, toHex } from "@inquest/publisher";
import {
  REGISTER_ENCLAVE_DISCRIMINATOR,
  SET_ENCLAVE_POLICY_DISCRIMINATOR,
  VerifyError,
  assertIdlDiscriminators,
  createIdentity,
  enclavePda,
  registerEnclaveIx,
  setEnclavePolicyIx,
  verifyAttestation,
  type Attestation,
} from "../src/index.js";
import { CODE_HASH, SIM, mockDstack, repoJson } from "./helpers.js";

describe("verifyAttestation", () => {
  it("accepts the simulator fixture and flags it as not signature-valid", () => {
    const v = verifyAttestation(SIM);
    expect(v.pubkey).toBe(SIM.pubkey);
    expect(toHex(v.measurement)).toBe(SIM.measurement_hex);
    expect(v.signatureValid).toBe(false);
  });

  it("accepts a freshly created identity", async () => {
    const id = await createIdentity(mockDstack().client, CODE_HASH);
    expect(verifyAttestation(id.attestation).pubkey).toBe(id.signer.address);
  });

  const other = "11111111111111111111111111111111";
  const tamper: [string, (a: Attestation) => Attestation, RegExp][] = [
    ["pubkey swapped", (a) => ({ ...a, pubkey: other }), /not bound/],
    ["code_hash swapped", (a) => ({ ...a, code_hash: "0".repeat(40) }), /not bound/],
    ["bad code_hash", (a) => ({ ...a, code_hash: "abc" }), /INQUEST_CODE_HASH/],
    ["bad pubkey", (a) => ({ ...a, pubkey: "not-base58!" }), /not a base58/],
    ["measurement claimed wrong", (a) => ({ ...a, measurement_hex: "00".repeat(48) }), /RTMR3/],
    ["doc_hash claimed wrong", (a) => ({ ...a, doc_hash_hex: "00".repeat(32) }), /SHA-256/],
    ["report_data claimed wrong", (a) => ({ ...a, report_data_hex: "00".repeat(64) }), /report_data_hex/],
    ["platform not TDX", (a) => ({ ...a, platform: 1 as unknown as 5 }), /Intel TDX/],
  ];
  it.each(tamper)("rejects %s", (_n, f, re) => {
    expect(() => verifyAttestation(f(SIM))).toThrow(VerifyError);
    expect(() => verifyAttestation(f(SIM))).toThrow(re);
  });

  it("rejects a quote whose report_data byte was flipped", () => {
    const q = fromHex(SIM.quote_hex);
    q[600] = (q[600] ?? 0) ^ 1;
    expect(() => verifyAttestation({ ...SIM, quote_hex: toHex(q) })).toThrow(/not bound/);
  });
});

describe("gate enclave instructions", () => {
  it("discriminators match idl/inquest_gate.json", () => {
    expect(() => assertIdlDiscriminators(repoJson("idl/inquest_gate.json"))).not.toThrow();
  });

  it("assertIdlDiscriminators fails on a mismatching IDL", () => {
    const idl = repoJson("idl/inquest_gate.json") as { instructions: { name: string; discriminator: number[] }[] };
    const bad = { instructions: idl.instructions.map((i) => ({ ...i, discriminator: [0, 0, 0, 0, 0, 0, 0, 0] })) };
    expect(() => assertIdlDiscriminators(bad)).toThrow(/register_enclave/);
  });

  const admin = address("4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T");
  const pubkey = address(SIM.pubkey);
  const measurement = fromHex(SIM.measurement_hex);
  const docHash = fromHex(SIM.doc_hash_hex);

  it("register_enclave: accounts and borsh args (pubkey, platform, measurement, doc_hash, expires_at)", async () => {
    const ix = await registerEnclaveIx({ admin, pubkey, platform: 5, measurement, docHash, expiresAt: 1_800_000_000n });
    expect(ix.programAddress).toBe(GATE_PROGRAM_ID);
    expect(ix.accounts).toEqual([
      { address: admin, role: AccountRole.WRITABLE_SIGNER },
      { address: await configPda(), role: AccountRole.READONLY },
      { address: await enclavePda(pubkey), role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ]);
    const d = ix.data!;
    expect(d).toHaveLength(8 + 32 + 1 + 48 + 32 + 8);
    expect(toHex(d.subarray(0, 8))).toBe(toHex(REGISTER_ENCLAVE_DISCRIMINATOR));
    expect(d[40]).toBe(5);
    expect(toHex(d.subarray(41, 89))).toBe(SIM.measurement_hex);
    expect(toHex(d.subarray(89, 121))).toBe(SIM.doc_hash_hex);
    expect(Buffer.from(d.subarray(121)).readBigInt64LE()).toBe(1_800_000_000n);
  });

  it("register_enclave rejects wrong-size measurement and doc_hash", async () => {
    const base = { admin, pubkey, platform: 5, measurement, docHash, expiresAt: 1n };
    await expect(registerEnclaveIx({ ...base, measurement: new Uint8Array(32) })).rejects.toThrow(/measurement/);
    await expect(registerEnclaveIx({ ...base, docHash: new Uint8Array(48) })).rejects.toThrow(/doc_hash/);
  });

  it("set_enclave_policy: admin signer, config writable, (mode u8, measurement 48)", async () => {
    const ix = await setEnclavePolicyIx({ admin, mode: 1, measurement });
    expect(ix.accounts).toEqual([
      { address: admin, role: AccountRole.READONLY_SIGNER },
      { address: await configPda(), role: AccountRole.WRITABLE },
    ]);
    expect(toHex(ix.data!.subarray(0, 8))).toBe(toHex(SET_ENCLAVE_POLICY_DISCRIMINATOR));
    expect(ix.data![8]).toBe(1);
    expect(ix.data).toHaveLength(8 + 1 + 48);
  });

  it("enclave PDA is per-signer", async () => {
    expect(await enclavePda(pubkey)).not.toBe(await enclavePda(admin));
  });
});
