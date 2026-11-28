// Gate enclave-mode admin instructions (contract §15, idl/inquest_gate.json).
import { createHash } from "node:crypto";
import {
  AccountRole,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";
import { GATE_PROGRAM_ID, SYSTEM_PROGRAM_ID, concatBytes, configPda, i64, u8 } from "@inquest/publisher";

export const ENCLAVE_SEED = "enclave";

function anchorDisc(name: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(`global:${name}`).digest().subarray(0, 8));
}

/** Anchor discriminators, sha256("global:<ix>")[0..8]; pinned against the IDL in tests and at send time. */
export const REGISTER_ENCLAVE_DISCRIMINATOR = anchorDisc("register_enclave");
export const SET_ENCLAVE_POLICY_DISCRIMINATOR = anchorDisc("set_enclave_policy");

export async function enclavePda(pubkey: Address, gate: Address = GATE_PROGRAM_ID): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: gate,
    seeds: [ENCLAVE_SEED, getAddressEncoder().encode(pubkey)],
  });
  return pda;
}

function fixed(name: string, b: Uint8Array, len: number): Uint8Array {
  if (b.length !== len) throw new Error(`${name} must be ${len} bytes, got ${b.length}`);
  return b;
}

export interface RegisterEnclaveArgs {
  admin: Address;
  pubkey: Address;
  platform: number;
  measurement: Uint8Array;
  docHash: Uint8Array;
  expiresAt: bigint;
  gate?: Address;
}

export async function registerEnclaveIx(a: RegisterEnclaveArgs): Promise<Instruction> {
  const gate = a.gate ?? GATE_PROGRAM_ID;
  return {
    programAddress: gate,
    accounts: [
      { address: a.admin, role: AccountRole.WRITABLE_SIGNER },
      { address: await configPda(gate), role: AccountRole.READONLY },
      { address: await enclavePda(a.pubkey, gate), role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes([
      REGISTER_ENCLAVE_DISCRIMINATOR,
      new Uint8Array(getAddressEncoder().encode(a.pubkey)),
      u8(a.platform),
      fixed("measurement", a.measurement, 48),
      fixed("doc_hash", a.docHash, 32),
      i64(a.expiresAt),
    ]),
  };
}

export async function setEnclavePolicyIx(a: {
  admin: Address;
  mode: number;
  measurement: Uint8Array;
  gate?: Address;
}): Promise<Instruction> {
  const gate = a.gate ?? GATE_PROGRAM_ID;
  return {
    programAddress: gate,
    accounts: [
      { address: a.admin, role: AccountRole.READONLY_SIGNER },
      { address: await configPda(gate), role: AccountRole.WRITABLE },
    ],
    data: concatBytes([SET_ENCLAVE_POLICY_DISCRIMINATOR, u8(a.mode), fixed("measurement", a.measurement, 48)]),
  };
}

/** Throws unless the IDL's discriminators equal the ones these builders use. */
export function assertIdlDiscriminators(idl: unknown): void {
  const ixs = (idl as { instructions?: { name: string; discriminator: number[] }[] }).instructions ?? [];
  for (const [name, want] of [
    ["register_enclave", REGISTER_ENCLAVE_DISCRIMINATOR],
    ["set_enclave_policy", SET_ENCLAVE_POLICY_DISCRIMINATOR],
  ] as const) {
    const got = ixs.find((i) => i.name === name)?.discriminator;
    if (!got || got.length !== 8 || got.some((b, i) => b !== want[i])) {
      throw new Error(`IDL discriminator for ${name} does not match the builder`);
    }
  }
}
