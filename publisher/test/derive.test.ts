import { describe, expect, it } from "vitest";
import {
  ASSET_HASH_DOMAIN,
  GATE_PROGRAM_ID,
  SAS_PROGRAM_ID,
  assetHash,
  assetPda,
  attestationAddress,
  configPda,
  credentialAddress,
  deriveAll,
  isValidAssetId,
  schemaAddress,
  toHex,
  InvalidAssetIdError,
} from "../src/index.js";
import { A, V, testKeys } from "./fixture.js";

describe("derivation chain == fixture", () => {
  const d = V.derivation;

  it("program ids and domain match", () => {
    expect(GATE_PROGRAM_ID).toBe(V.programs.gate);
    expect(SAS_PROGRAM_ID).toBe(V.programs.sas);
    expect(ASSET_HASH_DOMAIN).toBe(d.asset_hash_domain);
  });

  it("fixed seeds reproduce the fixture pubkeys", async () => {
    const k = await testKeys();
    expect(k.admin.address).toBe(V.keys.admin);
    expect(k.publisher.address).toBe(V.keys.publisher);
  });

  it("asset_hash", () => {
    expect(toHex(assetHash(d.asset_id))).toBe(d.asset_hash_hex);
  });

  it("asset_pda", async () => {
    expect(await assetPda(d.asset_id)).toBe(d.asset_pda);
  });

  it("credential, schema, attestation", async () => {
    const cred = await credentialAddress(A(V.keys.admin));
    expect(cred).toBe(d.credential);
    const schema = await schemaAddress(cred);
    expect(schema).toBe(d.schema);
    expect(await attestationAddress(cred, schema, A(d.asset_pda))).toBe(d.attestation);
  });

  it("deriveAll from asset_id + admin", async () => {
    expect(await deriveAll(d.asset_id, A(V.keys.admin))).toEqual({
      asset_id: d.asset_id,
      asset_hash_hex: d.asset_hash_hex,
      asset_pda: d.asset_pda,
      credential: d.credential,
      schema: d.schema,
      attestation: d.attestation,
    });
  });

  it("different asset ids give different attestations", async () => {
    const a = await deriveAll("INQ-IN-2026-0001", A(V.keys.admin));
    const b = await deriveAll("INQ-IN-2026-0002", A(V.keys.admin));
    expect(a.attestation).not.toBe(b.attestation);
  });

  it("config PDA is deterministic and off the asset PDA space", async () => {
    expect(await configPda()).toBe(await configPda());
    expect(await configPda()).not.toBe(d.asset_pda);
  });
});

describe("asset_id charset ^[A-Z0-9-]{1,64}$", () => {
  it.each(["A", "INQ-IN-2026-0001", "X".repeat(64), "0-9", "A--B"])("accepts %s", (id) => {
    expect(isValidAssetId(id)).toBe(true);
    expect(() => assetHash(id)).not.toThrow();
  });
  it.each(["", "inq-1", "INQ_1", "INQ 1", "X".repeat(65), "INQ-É", "INQ-1\n", "-", "---", "-INQ", "INQ-"])("rejects %j", (id) => {
    expect(isValidAssetId(id)).toBe(false);
    expect(() => assetHash(id)).toThrow(InvalidAssetIdError);
  });
});
