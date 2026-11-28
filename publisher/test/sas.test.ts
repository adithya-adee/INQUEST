import { AccountRole, getAddressEncoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  SAS_EVENT_AUTHORITY,
  SAS_PROGRAM_ID,
  SCHEMA_FIELD_NAMES,
  SCHEMA_LAYOUT,
  SYSTEM_PROGRAM_ID,
  closeAttestationIx,
  concatBytes,
  createAttestationIx,
  createCredentialIx,
  createSchemaIx,
  fromHex,
  i64,
  toHex,
  u32,
  utf8,
} from "../src/index.js";
import { A, V } from "./fixture.js";

const enc = getAddressEncoder();
const admin = A(V.keys.admin);
const publisher = A(V.keys.publisher);
const credential = A(V.derivation.credential);
const schema = A(V.derivation.schema);
const attestation = A(V.derivation.attestation);
const nonce = A(V.derivation.asset_pda);
const { READONLY, WRITABLE, READONLY_SIGNER, WRITABLE_SIGNER } = AccountRole;

describe("SAS instruction layouts", () => {
  it("schema constants equal the fixture", () => {
    expect(SCHEMA_LAYOUT).toEqual(V.schema.layout);
    expect(SCHEMA_FIELD_NAMES).toEqual(V.schema.field_names);
  });

  it("CreateCredential (tag 0)", () => {
    const ix = createCredentialIx({ payer: admin, authority: admin, credential, signers: [publisher] });
    expect(ix.programAddress).toBe(SAS_PROGRAM_ID);
    expect(ix.accounts).toEqual([
      { address: admin, role: WRITABLE_SIGNER },
      { address: credential, role: WRITABLE },
      { address: admin, role: READONLY_SIGNER },
      { address: SYSTEM_PROGRAM_ID, role: READONLY },
    ]);
    const expected = concatBytes([Uint8Array.of(0), u32(7), utf8("inquest"), u32(1), new Uint8Array(enc.encode(publisher))]);
    expect(toHex(ix.data!)).toBe(toHex(expected));
  });

  it("CreateSchema (tag 1)", () => {
    const ix = createSchemaIx({ payer: admin, authority: admin, credential, schema });
    expect(ix.accounts).toEqual([
      { address: admin, role: WRITABLE_SIGNER },
      { address: admin, role: READONLY_SIGNER },
      { address: credential, role: READONLY },
      { address: schema, role: WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: READONLY },
    ]);
    const desc = "INQUEST verified asset: verdict, NAV, evidence root, input and code hashes";
    const expected = concatBytes([
      Uint8Array.of(1),
      u32(13),
      utf8("inquest-asset"),
      u32(desc.length),
      utf8(desc),
      u32(11),
      Uint8Array.from(V.schema.layout),
      u32(11),
      ...V.schema.field_names.map((n) => concatBytes([u32(n.length), utf8(n)])),
    ]);
    expect(toHex(ix.data!)).toBe(toHex(expected));
  });

  it("CreateAttestation (tag 6): nonce 32 | u32 len | data | i64 expiry", () => {
    const data = fromHex(V.data_hex);
    const ix = createAttestationIx({ payer: publisher, signer: publisher, credential, schema, attestation, nonce, data, expiry: BigInt(V.expiry) });
    expect(ix.accounts).toEqual([
      { address: publisher, role: WRITABLE_SIGNER },
      { address: publisher, role: READONLY_SIGNER },
      { address: credential, role: READONLY },
      { address: schema, role: READONLY },
      { address: attestation, role: WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: READONLY },
    ]);
    const d = ix.data!;
    expect(d.length).toBe(1 + 32 + 4 + 177 + 8);
    expect(toHex(d)).toBe(
      toHex(concatBytes([Uint8Array.of(6), new Uint8Array(enc.encode(nonce)), u32(177), data, i64(BigInt(V.expiry))])),
    );
  });

  it("CreateAttestation refuses expiry 0", () => {
    expect(() =>
      createAttestationIx({ payer: publisher, signer: publisher, credential, schema, attestation, nonce, data: new Uint8Array(), expiry: 0n }),
    ).toThrow(/expiry/);
  });

  it("CloseAttestation (tag 7)", () => {
    const ix = closeAttestationIx({ payer: publisher, signer: publisher, credential, attestation });
    expect(ix.accounts).toEqual([
      { address: publisher, role: WRITABLE_SIGNER },
      { address: publisher, role: READONLY_SIGNER },
      { address: credential, role: READONLY },
      { address: attestation, role: WRITABLE },
      { address: SAS_EVENT_AUTHORITY, role: READONLY },
      { address: SYSTEM_PROGRAM_ID, role: READONLY },
      { address: SAS_PROGRAM_ID, role: READONLY },
    ]);
    expect(toHex(ix.data!)).toBe("07");
  });
});
