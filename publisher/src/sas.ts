// Hand-encoded SAS instructions (contract §10 table), byte-identical to
// programs/gate/tests/common/mod.rs. Tag = AttestationServiceInstruction (u8).
import { AccountRole, getAddressEncoder, type Address, type Instruction } from "@solana/kit";
import {
  CREDENTIAL_NAME,
  SAS_EVENT_AUTHORITY,
  SAS_PROGRAM_ID,
  SCHEMA_DESCRIPTION,
  SCHEMA_FIELD_NAMES,
  SCHEMA_LAYOUT,
  SCHEMA_NAME,
  SYSTEM_PROGRAM_ID,
} from "./constants.js";
import { concatBytes, i64, u32, u8, utf8, vec } from "./bytes.js";

export const IX_CREATE_CREDENTIAL = 0;
export const IX_CREATE_SCHEMA = 1;
export const IX_CREATE_ATTESTATION = 6;
export const IX_CLOSE_ATTESTATION = 7;

const addr = getAddressEncoder();
const { READONLY, WRITABLE, READONLY_SIGNER, WRITABLE_SIGNER } = AccountRole;

export function createCredentialIx(p: {
  payer: Address;
  authority: Address;
  credential: Address;
  signers: readonly Address[];
}): Instruction {
  return {
    programAddress: SAS_PROGRAM_ID,
    accounts: [
      { address: p.payer, role: WRITABLE_SIGNER },
      { address: p.credential, role: WRITABLE },
      { address: p.authority, role: READONLY_SIGNER },
      { address: SYSTEM_PROGRAM_ID, role: READONLY },
    ],
    data: concatBytes([
      u8(IX_CREATE_CREDENTIAL),
      vec(utf8(CREDENTIAL_NAME)),
      u32(p.signers.length),
      ...p.signers.map((s) => new Uint8Array(addr.encode(s))),
    ]),
  };
}

export function createSchemaIx(p: {
  payer: Address;
  authority: Address;
  credential: Address;
  schema: Address;
}): Instruction {
  return {
    programAddress: SAS_PROGRAM_ID,
    accounts: [
      { address: p.payer, role: WRITABLE_SIGNER },
      { address: p.authority, role: READONLY_SIGNER },
      { address: p.credential, role: READONLY },
      { address: p.schema, role: WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: READONLY },
    ],
    data: concatBytes([
      u8(IX_CREATE_SCHEMA),
      vec(utf8(SCHEMA_NAME)),
      vec(utf8(SCHEMA_DESCRIPTION)),
      vec(Uint8Array.from(SCHEMA_LAYOUT)),
      u32(SCHEMA_FIELD_NAMES.length),
      ...SCHEMA_FIELD_NAMES.map((n) => vec(utf8(n))),
    ]),
  };
}

export function createAttestationIx(p: {
  payer: Address;
  signer: Address;
  credential: Address;
  schema: Address;
  attestation: Address;
  nonce: Address;
  data: Uint8Array;
  expiry: bigint;
}): Instruction {
  if (p.expiry <= 0n) throw new Error("expiry must be > 0 (never 0)");
  return {
    programAddress: SAS_PROGRAM_ID,
    accounts: [
      { address: p.payer, role: WRITABLE_SIGNER },
      { address: p.signer, role: READONLY_SIGNER },
      { address: p.credential, role: READONLY },
      { address: p.schema, role: READONLY },
      { address: p.attestation, role: WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: READONLY },
    ],
    data: concatBytes([
      u8(IX_CREATE_ATTESTATION),
      new Uint8Array(addr.encode(p.nonce)),
      vec(p.data),
      i64(p.expiry),
    ]),
  };
}

export function closeAttestationIx(p: {
  payer: Address;
  signer: Address;
  credential: Address;
  attestation: Address;
}): Instruction {
  return {
    programAddress: SAS_PROGRAM_ID,
    accounts: [
      { address: p.payer, role: WRITABLE_SIGNER },
      { address: p.signer, role: READONLY_SIGNER },
      { address: p.credential, role: READONLY },
      { address: p.attestation, role: WRITABLE },
      { address: SAS_EVENT_AUTHORITY, role: READONLY },
      { address: SYSTEM_PROGRAM_ID, role: READONLY },
      { address: SAS_PROGRAM_ID, role: READONLY },
    ],
    data: Uint8Array.of(IX_CLOSE_ATTESTATION),
  };
}
