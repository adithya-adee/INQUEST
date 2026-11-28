// SAS ChangeAuthorizedSigners (tag 3): replaces the credential's authorized
// signer list. Same 1-byte-tag encoding as the other SAS instructions in
// publisher/src/sas.ts (contract §10). Proven against the real SAS binary in
// scripts/test/litesvm.test.ts.
import { AccountRole, getAddressEncoder, type Address, type Instruction } from "@solana/kit";
import { SAS_PROGRAM_ID, SYSTEM_PROGRAM_ID, concatBytes, u32, u8 } from "@inquest/publisher";

export const IX_CHANGE_AUTHORIZED_SIGNERS = 3;

const addr = getAddressEncoder();

export function changeAuthorizedSignersIx(p: {
  payer: Address;
  authority: Address;
  credential: Address;
  signers: readonly Address[];
}): Instruction {
  if (p.signers.length === 0) throw new Error("a credential needs at least one authorized signer");
  if (new Set(p.signers).size !== p.signers.length) throw new Error("duplicate authorized signer");
  return {
    programAddress: SAS_PROGRAM_ID,
    accounts: [
      { address: p.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: p.authority, role: AccountRole.READONLY_SIGNER },
      { address: p.credential, role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes([
      u8(IX_CHANGE_AUTHORIZED_SIGNERS),
      u32(p.signers.length),
      ...p.signers.map((s) => new Uint8Array(addr.encode(s))),
    ]),
  };
}
