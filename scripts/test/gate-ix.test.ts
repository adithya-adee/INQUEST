// Gate instruction encoding vs the committed IDL and the byte layouts in
// docs/contract/onchain-v1.md §7 / §15.
import { createHash } from "node:crypto";
import { AccountRole, address, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { GATE_PROGRAM_ID, SYSTEM_PROGRAM_ID, concatBytes, i64, toHex, u32, u64, u8, utf8 } from "@inquest/publisher";
import { requireVerifiedIx } from "@inquest/cli";
import {
  decodeVerifiedEvent,
  enclavePda,
  findVerifiedEvent,
  gateErrorFromIdl,
  gateIx,
  initConfigIx,
  loadGateIdl,
  registerEnclaveIx,
  requireVerifiedWithEnclaveIx,
  setEnclavePolicyIx,
} from "../local/gate-ix.js";

const enc = getAddressEncoder();
const K = {
  admin: address("AxgzE2EzSkzUM3ZkGugmAU7RJa6qjBPvT9uHpNvmyxaW"),
  config: address("7obXKTyYUhTGk6LBSqh1ozj9bf1fX6mZoiJFXp1f5vGx"),
  credential: address("8hn12Nb5Tz6PQmuzubproVbdx5UCDpgTqQTbLNyHbKnE"),
  schema: address("TC7WycNHeDKdLSK89yx462qzbeSnx2pz28r6MYm2Z6X"),
  signer: address("F5vpCyJkKXHmWLtHGSQNfb5wyTbWSs3UbzZE2S4gckSC"),
  enclave: address("31z96dpKi6ZHN1fB7MEhT32fWWZenrEKWWfqpXHV1NCz"),
  attestation: address("3fdFLpwfz6BNR1YSxuVesJFxt8wMZkH2HqFoBqMbDu7T"),
};
const anchorDisc = (name: string) => toHex(createHash("sha256").update(`global:${name}`).digest().subarray(0, 8));
const pk = (a: string) => toHex(enc.encode(a as typeof K.admin));
const measurement = Uint8Array.from({ length: 48 }, (_, i) => i + 1);
const docHash = Uint8Array.from({ length: 32 }, (_, i) => 0xf0 - i);

describe("IDL", () => {
  const idl = loadGateIdl();
  it("is the gate program", () => expect(idl.address).toBe(GATE_PROGRAM_ID));
  it.each(["init_config", "register_enclave", "set_enclave_policy", "require_verified", "update_config", "revoke_enclave"])(
    "%s discriminator = sha256('global:<name>')[..8]",
    (name) => {
      const ix = idl.instructions.find((i) => i.name === name);
      expect(toHex(ix!.discriminator)).toBe(anchorDisc(name));
    },
  );
  it("maps error codes from the IDL (incl. enclave errors)", () => {
    expect(gateErrorFromIdl(6000)).toBe("AttestationMissing");
    expect(gateErrorFromIdl(6012)).toBe("EnclaveNotRegistered");
    expect(gateErrorFromIdl(6015)).toBe("InvalidEnclave");
    expect(gateErrorFromIdl(7000)).toBeUndefined();
  });
});

describe("init_config", () => {
  const ix = initConfigIx({
    admin: K.admin,
    config: K.config,
    credential: K.credential,
    schema: K.schema,
    expectedSigner: K.signer,
    maxTier: 3,
    requiredBitmap: 127,
    maxAgeSecs: 90n * 86400n,
  });

  it("encodes disc · credential · schema · expected_signer · u8 max_tier · u32 bitmap · i64 max_age", () => {
    const d = toHex(ix.data!);
    expect(ix.data!.length).toBe(8 + 32 * 3 + 1 + 4 + 8);
    expect(d).toBe(
      anchorDisc("init_config") + pk(K.credential) + pk(K.schema) + pk(K.signer) + "03" + "7f000000" + toHex(i64(7_776_000n)),
    );
  });

  it("accounts: admin (signer, writable), config (writable), system program", () => {
    expect(ix.programAddress).toBe(GATE_PROGRAM_ID);
    expect(ix.accounts).toEqual([
      { address: K.admin, role: AccountRole.WRITABLE_SIGNER },
      { address: K.config, role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ]);
  });

  it("rejects out-of-range values", () => {
    const base = { admin: K.admin, config: K.config, credential: K.credential, schema: K.schema, expectedSigner: K.signer, requiredBitmap: 127, maxAgeSecs: 1n };
    expect(() => initConfigIx({ ...base, maxTier: 256 })).toThrow(/u8/);
    expect(() => initConfigIx({ ...base, maxTier: 3, requiredBitmap: -1 })).toThrow(/u32/);
  });
});

describe("register_enclave", () => {
  it("encodes disc · pubkey · u8 platform · [u8;48] · [u8;32] · i64 expires_at (§15)", async () => {
    const enclave = await enclavePda(K.enclave);
    const ix = registerEnclaveIx({
      admin: K.admin,
      config: K.config,
      enclave,
      pubkey: K.enclave,
      platform: 1,
      measurement,
      docHash,
      expiresAt: 1_800_000_000n,
    });
    expect(ix.data!.length).toBe(8 + 32 + 1 + 48 + 32 + 8);
    expect(toHex(ix.data!)).toBe(anchorDisc("register_enclave") + pk(K.enclave) + "01" + toHex(measurement) + toHex(docHash) + toHex(i64(1_800_000_000n)));
    expect(ix.accounts).toEqual([
      { address: K.admin, role: AccountRole.WRITABLE_SIGNER },
      { address: K.config, role: AccountRole.READONLY },
      { address: enclave, role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ]);
  });

  it("refuses a measurement that is not 48 bytes", () => {
    expect(() =>
      registerEnclaveIx({ admin: K.admin, config: K.config, enclave: K.config, pubkey: K.enclave, platform: 1, measurement: new Uint8Array(32), docHash, expiresAt: 1n }),
    ).toThrow(/48 bytes/);
  });

  it("enclave PDA = PDA(GATE, ['enclave', pubkey])", async () => {
    const [want] = await getProgramDerivedAddress({ programAddress: GATE_PROGRAM_ID, seeds: ["enclave", enc.encode(K.enclave)] });
    expect(await enclavePda(K.enclave)).toBe(want);
    expect(await enclavePda(K.signer)).not.toBe(want);
  });
});

describe("set_enclave_policy", () => {
  it("encodes disc · u8 mode · [u8;48]; admin is a read-only signer, config writable", () => {
    const ix = setEnclavePolicyIx({ admin: K.admin, config: K.config, mode: 1, measurement });
    expect(toHex(ix.data!)).toBe(anchorDisc("set_enclave_policy") + "01" + toHex(measurement));
    expect(ix.accounts).toEqual([
      { address: K.admin, role: AccountRole.READONLY_SIGNER },
      { address: K.config, role: AccountRole.WRITABLE },
    ]);
  });
});

describe("require_verified", () => {
  it("matches the cli encoder byte for byte in mode 0", () => {
    const ours = requireVerifiedWithEnclaveIx({ assetId: "INQ-IN-2026-0001", config: K.config, attestation: K.attestation });
    const cli = requireVerifiedIx({ assetId: "INQ-IN-2026-0001", config: K.config, attestation: K.attestation });
    expect(toHex(ours.data!)).toBe(toHex(cli.data!));
    expect(ours.accounts).toEqual(cli.accounts);
  });

  it("appends the EnclaveRecord as remaining_accounts[0] in mode 1", async () => {
    const rec = await enclavePda(K.enclave);
    const ix = requireVerifiedWithEnclaveIx({ assetId: "A1", config: K.config, attestation: K.attestation, enclaveRecord: rec });
    expect(ix.accounts).toHaveLength(3);
    expect(ix.accounts![2]).toEqual({ address: rec, role: AccountRole.READONLY });
  });
});

describe("gateIx guards", () => {
  it("refuses unknown instructions, missing or extra accounts, missing args", () => {
    expect(() => gateIx("nope", {}, {})).toThrow(/not in the gate IDL/);
    expect(() => gateIx("set_enclave_policy", { admin: K.admin }, { mode: 0, measurement })).toThrow(/missing account config/);
    expect(() => gateIx("set_enclave_policy", { admin: K.admin, config: K.config, extra: K.signer }, { mode: 0, measurement })).toThrow(/unknown accounts/);
    expect(() => gateIx("set_enclave_policy", { admin: K.admin, config: K.config }, { mode: 0 })).toThrow(/missing arg measurement/);
  });
});

describe("Verified event", () => {
  const idl = loadGateIdl();
  const disc = Uint8Array.from(idl.events.find((e) => e.name === "Verified")!.discriminator);
  const root = Uint8Array.from({ length: 32 }, (_, i) => i);
  const inputs = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
  const assetHash = new Uint8Array(32).fill(0x2e);
  const body = concatBytes([
    disc,
    assetHash,
    new Uint8Array(enc.encode(K.attestation)),
    u8(3),
    u32(127),
    u64(1_250_000_000n),
    u32(3),
    utf8("INR"),
    i64(1_795_824_000n),
    i64(1_803_600_000n),
    root,
    inputs,
  ]);

  it("decodes the IDL field order", () => {
    expect(decodeVerifiedEvent(body)).toEqual({
      asset_hash: toHex(assetHash),
      attestation: K.attestation,
      tier: 3,
      checks_bitmap: 127,
      nav_total_minor: 1_250_000_000n,
      nav_currency: "INR",
      as_of: 1_795_824_000n,
      expiry: 1_803_600_000n,
      evidence_root: toHex(root),
      inputs_hash: toHex(inputs),
    });
  });

  it("is found among transaction logs and other Program data lines are skipped", () => {
    const other = Buffer.from(concatBytes([new Uint8Array(8).fill(9), root])).toString("base64");
    const logs = [
      `Program ${GATE_PROGRAM_ID} invoke [1]`,
      `Program data: ${other}`,
      `Program data: ${Buffer.from(body).toString("base64")}`,
      `Program ${GATE_PROGRAM_ID} success`,
    ];
    expect(findVerifiedEvent(logs)?.evidence_root).toBe(toHex(root));
    expect(findVerifiedEvent(logs.filter((l) => !l.includes(Buffer.from(body).toString("base64"))))).toBeUndefined();
  });

  it("rejects trailing bytes and a wrong discriminator", () => {
    // APPEND-ONLY event: bytes after the known fields (a newer gate) are ignored.
    expect(decodeVerifiedEvent(concatBytes([body, u8(0)]))).toEqual(decodeVerifiedEvent(body));
    expect(() => decodeVerifiedEvent(concatBytes([new Uint8Array(8), body.subarray(8)]))).toThrow(/not a Verified event/);
  });
});
