// SAS ChangeAuthorizedSigners (tag 3) encoding, same conventions as contract §10.
import { AccountRole, address, getAddressEncoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { SAS_PROGRAM_ID, SYSTEM_PROGRAM_ID, toHex } from "@inquest/publisher";
import { IX_CHANGE_AUTHORIZED_SIGNERS, changeAuthorizedSignersIx } from "../local/sas-signers.js";

const enc = getAddressEncoder();
const admin = address("AxgzE2EzSkzUM3ZkGugmAU7RJa6qjBPvT9uHpNvmyxaW");
const credential = address("8hn12Nb5Tz6PQmuzubproVbdx5UCDpgTqQTbLNyHbKnE");
const publisher = address("F5vpCyJkKXHmWLtHGSQNfb5wyTbWSs3UbzZE2S4gckSC");
const enclave = address("31z96dpKi6ZHN1fB7MEhT32fWWZenrEKWWfqpXHV1NCz");

describe("changeAuthorizedSignersIx", () => {
  const ix = changeAuthorizedSignersIx({ payer: admin, authority: admin, credential, signers: [publisher, enclave] });

  it("data = u8 tag 3 · u32 count · 32 bytes per signer", () => {
    expect(IX_CHANGE_AUTHORIZED_SIGNERS).toBe(3);
    expect(ix.data!.length).toBe(1 + 4 + 64);
    expect(toHex(ix.data!)).toBe("03" + "02000000" + toHex(enc.encode(publisher)) + toHex(enc.encode(enclave)));
  });

  it("accounts: payer (s,w), authority (s), credential (w), system program", () => {
    expect(ix.programAddress).toBe(SAS_PROGRAM_ID);
    expect(ix.accounts).toEqual([
      { address: admin, role: AccountRole.WRITABLE_SIGNER },
      { address: admin, role: AccountRole.READONLY_SIGNER },
      { address: credential, role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ]);
  });

  it("refuses an empty or duplicated signer list", () => {
    expect(() => changeAuthorizedSignersIx({ payer: admin, authority: admin, credential, signers: [] })).toThrow(/at least one/);
    expect(() => changeAuthorizedSignersIx({ payer: admin, authority: admin, credential, signers: [enclave, enclave] })).toThrow(/duplicate/);
  });
});
