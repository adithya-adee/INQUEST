import { beforeAll, describe, expect, it } from "vitest";
import { AccountRole, address } from "@solana/kit";
import { GATE_PROGRAM_ID, SYSTEM_PROGRAM_ID, configPda, fromHex, toHex } from "@inquest/publisher";
import {
  REGISTER_ENCLAVE_DISCRIMINATOR,
  SET_ENCLAVE_POLICY_DISCRIMINATOR,
  assertIdlDiscriminators,
  createIdentity,
  enclavePda,
  generateDevPki,
  loadTrustRoots,
  registerEnclaveIx,
  setEnclavePolicyIx,
  toPem,
  verifyAttestation,
  type Attestation,
  type VerifyReport,
} from "../src/index.js";
import { CODE_HASH, DEV_ROOTS, SIM, memoryQe, mockDstack, repoJson } from "./helpers.js";

const failed = (r: VerifyReport) => r.checks.filter((c) => !c.ok).map((c) => c.name);

describe("verifyAttestation", () => {
  let A: Attestation;
  beforeAll(async () => {
    A = (await createIdentity(mockDstack().client, CODE_HASH, { qe: memoryQe })).attestation;
  });

  it("passes every check for a QE-signed attestation against the dev root", () => {
    const v = verifyAttestation(A, { trustRoots: DEV_ROOTS });
    expect(failed(v)).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.trustRoot?.name).toBe("INQUEST local dev root");
    expect(toHex(v.measurement!)).toBe(SIM.measurement_hex);
    expect(A.trust_root_fingerprint).toBe(DEV_ROOTS[0]!.fingerprint);
  });

  it("fails against a root the verifier does not trust", () => {
    const v = verifyAttestation(A, { trustRoots: loadTrustRoots(toPem(generateDevPki().root.cert.raw)) });
    expect(v.ok).toBe(false);
    expect(failed(v)).toEqual(["chain ends at a trusted root"]);
  });

  it("fails for the unsigned simulator quote", () => {
    const v = verifyAttestation({ ...SIM, trust_root_fingerprint: null }, { trustRoots: DEV_ROOTS });
    expect(v.ok).toBe(false);
    expect(failed(v)).toContain("quote signed by the attestation key");
  });

  const other = "11111111111111111111111111111111";
  const tamper: [string, (a: Attestation) => Attestation, string[]][] = [
    ["pubkey swapped", (a) => ({ ...a, pubkey: other }), ["report_data = SHA-512(domain || pubkey || code_hash)"]],
    ["code_hash swapped", (a) => ({ ...a, code_hash: "0".repeat(40) }), ["report_data = SHA-512(domain || pubkey || code_hash)"]],
    ["bad code_hash", (a) => ({ ...a, code_hash: "abc" }), ["code_hash is a 40-hex commit", "report_data = SHA-512(domain || pubkey || code_hash)"]],
    ["bad pubkey", (a) => ({ ...a, pubkey: "not-base58!" }), ["pubkey is a base58 Ed25519 key", "report_data = SHA-512(domain || pubkey || code_hash)"]],
    ["measurement claimed wrong", (a) => ({ ...a, measurement_hex: "00".repeat(48) }), ["measurement_hex = RTMR3"]],
    ["doc_hash claimed wrong", (a) => ({ ...a, doc_hash_hex: "00".repeat(32) }), ["doc_hash_hex = SHA-256(quote)"]],
    ["report_data claimed wrong", (a) => ({ ...a, report_data_hex: "00".repeat(64) }), ["report_data_hex matches the quote"]],
    ["platform not TDX", (a) => ({ ...a, platform: 1 as unknown as 5 }), ["platform is Intel TDX (5)"]],
    ["root fingerprint claimed wrong", (a) => ({ ...a, trust_root_fingerprint: "sha256:00" }), ["trust_root_fingerprint matches the chain root"]],
    ["quote not hex", (a) => ({ ...a, quote_hex: "zz" }), ["quote parses as TDX v4 (ECDSA P-256)"]],
  ];
  it.each(tamper)("fails when %s", (_n, f, want) => {
    const v = verifyAttestation(f(A), { trustRoots: DEV_ROOTS });
    expect(v.ok).toBe(false);
    expect(failed(v)).toEqual(want);
  });

  it("fails when a report_data byte in the signed quote is flipped", () => {
    const q = fromHex(A.quote_hex);
    q[600] = (q[600] ?? 0) ^ 1;
    expect(failed(verifyAttestation({ ...A, quote_hex: toHex(q) }, { trustRoots: DEV_ROOTS }))).toEqual([
      "quote signed by the attestation key",
      "report_data = SHA-512(domain || pubkey || code_hash)",
      "report_data_hex matches the quote",
      "doc_hash_hex = SHA-256(quote)",
    ]);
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
