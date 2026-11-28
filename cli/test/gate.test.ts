import { createHash } from "node:crypto";
import { AccountRole, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM, SolanaError, address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { GATE_PROGRAM_ID, configPda, toHex } from "@inquest/publisher";
import { GATE_ERRORS, REQUIRE_VERIFIED_DISCRIMINATOR, describeGateError, extractCustomErrorCode, gateErrorName, requireVerifiedIx } from "../src/index.js";

const ATT = address("HSg3KBv7KjNpeQDnuiWxLV8MCTfUGi5pZLv29gYCbUGs");

describe("require_verified instruction", () => {
  it("discriminator = sha256('global:require_verified')[0..8]", () => {
    const want = createHash("sha256").update("global:require_verified").digest().subarray(0, 8);
    expect(toHex(REQUIRE_VERIFIED_DISCRIMINATOR)).toBe(toHex(want));
    expect(REQUIRE_VERIFIED_DISCRIMINATOR.length).toBe(8);
  });

  it("data = disc | u32 LE len | utf8; accounts = [config, attestation] read-only", async () => {
    const config = await configPda();
    const ix = requireVerifiedIx({ assetId: "INQ-IN-2026-0001", config, attestation: ATT });
    expect(ix.programAddress).toBe(GATE_PROGRAM_ID);
    expect(ix.accounts).toEqual([
      { address: config, role: AccountRole.READONLY },
      { address: ATT, role: AccountRole.READONLY },
    ]);
    const hex = toHex(ix.data!);
    expect(hex).toBe(toHex(REQUIRE_VERIFIED_DISCRIMINATOR) + "10000000" + Buffer.from("INQ-IN-2026-0001").toString("hex"));
    expect(ix.data!.length).toBe(8 + 4 + 16);
  });

  it("no signer and no writable accounts", async () => {
    const ix = requireVerifiedIx({ assetId: "A", config: await configPda(), attestation: ATT });
    expect(ix.accounts!.every((a) => a.role === AccountRole.READONLY)).toBe(true);
  });
});

describe("gate error mapping (contract §8)", () => {
  it("maps 6000..6015 to names in order", () => {
    expect(Object.keys(GATE_ERRORS).map(Number)).toEqual([...Array(16).keys()].map((i) => 6000 + i));
    expect(gateErrorName(6000)).toBe("AttestationMissing");
    expect(gateErrorName(6003)).toBe("Expired");
    expect(gateErrorName(6004)).toBe("Stale");
    expect(gateErrorName(6006)).toBe("ChecksNotPassed");
    expect(gateErrorName(6009)).toBe("InvalidAssetId");
    expect(gateErrorName(6011)).toBe("QuorumMismatch");
    expect(gateErrorName(6012)).toBe("EnclaveNotRegistered");
    expect(gateErrorName(6015)).toBe("InvalidEnclave");
    expect(gateErrorName(6016)).toBeUndefined();
    expect(gateErrorName(0)).toBeUndefined();
  });

  it("extracts from a kit SolanaError, nested in a cause chain", () => {
    const inner = new SolanaError(SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM, { code: 6003, index: 0 });
    expect(extractCustomErrorCode(inner)).toBe(6003);
    const outer = new Error("preflight failed", { cause: new Error("tx failed", { cause: inner }) });
    expect(describeGateError(outer)).toMatchObject({ verified: false, error_code: 6003, error_name: "Expired" });
  });

  it("extracts from a raw RPC err object", () => {
    expect(extractCustomErrorCode({ InstructionError: [0, { Custom: 6005 }] })).toBe(6005);
    expect(extractCustomErrorCode({ InstructionError: [0, { Custom: 6002n }] })).toBe(6002);
  });

  it("extracts from Anchor logs and hex messages", () => {
    expect(extractCustomErrorCode("Program log: AnchorError ... Error Code: Stale. Error Number: 6004.")).toBe(6004);
    expect(extractCustomErrorCode(new Error("custom program error: 0x1776"))).toBe(6006);
    expect(extractCustomErrorCode({ context: { logs: ["x", "Error Number: 6001."] } })).toBe(6001);
  });

  it("unknown errors carry no code or name", () => {
    expect(describeGateError(new Error("blockhash not found"))).toEqual({ verified: false, message: "blockhash not found" });
    expect(extractCustomErrorCode({ InstructionError: [0, "InvalidAccountData"] })).toBeUndefined();
    const sys = describeGateError({ InstructionError: [0, { Custom: 1 }] });
    expect(sys.error_code).toBe(1);
    expect(sys.error_name).toBeUndefined();
  });
});
