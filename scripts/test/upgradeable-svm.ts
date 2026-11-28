// LiteSVM helper: litesvm's addProgram* load an upgradeable program with no
// upgrade authority (final). init_config needs one, so patch ProgramData's
// Option<Pubkey> authority in place (layout in ../local/upgradeable.ts).
import { getAddressEncoder, type Address } from "@solana/kit";
import type { LiteSVM } from "litesvm";
import { PROGRAM_DATA_AUTHORITY_OFFSET, PROGRAM_DATA_METADATA_LEN, programDataPda } from "../local/upgradeable.js";

export async function setUpgradeAuthority(svm: LiteSVM, program: Address, authority: Address | null): Promise<void> {
  const pd = await programDataPda(program);
  const acc = svm.getAccount(pd);
  if (!acc.exists) throw new Error(`ProgramData ${pd} missing; load ${program} first`);
  const data = new Uint8Array(acc.data);
  data.fill(0, PROGRAM_DATA_AUTHORITY_OFFSET, PROGRAM_DATA_METADATA_LEN);
  if (authority) {
    data[PROGRAM_DATA_AUTHORITY_OFFSET] = 1;
    data.set(getAddressEncoder().encode(authority), PROGRAM_DATA_AUTHORITY_OFFSET + 1);
  }
  svm.setAccount({ ...acc, data });
}
