// Gate `require_verified` instruction + Anchor error mapping (contract §7, §8).
import { createHash } from "node:crypto";
import {
  AccountRole,
  SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM,
  isSolanaError,
  type Address,
  type Instruction,
} from "@solana/kit";
import { GATE_PROGRAM_ID, concatBytes, u32, utf8 } from "@inquest/publisher";

/** Anchor discriminator: sha256("global:require_verified")[0..8]. */
export const REQUIRE_VERIFIED_DISCRIMINATOR: Uint8Array = new Uint8Array(
  createHash("sha256").update("global:require_verified").digest().subarray(0, 8),
);

export function requireVerifiedIx(p: {
  assetId: string;
  config: Address;
  attestation: Address;
  gate?: Address;
}): Instruction {
  return {
    programAddress: p.gate ?? GATE_PROGRAM_ID,
    accounts: [
      { address: p.config, role: AccountRole.READONLY },
      { address: p.attestation, role: AccountRole.READONLY },
    ],
    // borsh String: u32 LE byte length + utf8
    data: concatBytes([REQUIRE_VERIFIED_DISCRIMINATOR, u32(utf8(p.assetId).length), utf8(p.assetId)]),
  };
}

/** Append-only; Anchor custom error codes start at 6000. */
export const GATE_ERRORS: Readonly<Record<number, string>> = {
  6000: "AttestationMissing",
  6001: "WrongAddress",
  6002: "UntrustedIssuer",
  6003: "Expired",
  6004: "Stale",
  6005: "AssetMismatch",
  6006: "ChecksNotPassed",
  6007: "Unauthorized",
  6008: "MalformedAttestation",
  6009: "InvalidAssetId",
  6010: "InvalidConfig",
  6011: "QuorumMismatch",
  6012: "EnclaveNotRegistered",
  6013: "EnclaveMeasurementMismatch",
  6014: "EnclaveExpired",
  6015: "InvalidEnclave",
};

export function gateErrorName(code: number): string | undefined {
  return GATE_ERRORS[code];
}

/**
 * Find a custom program error code in whatever we got back: a kit
 * SolanaError chain, a raw RPC `err` ({ InstructionError: [i, { Custom: n }] }),
 * or log/message text ("custom program error: 0x1773", "Error Number: 6003").
 */
export function extractCustomErrorCode(err: unknown, depth = 0): number | undefined {
  if (err === null || err === undefined || depth > 8) return undefined;
  if (isSolanaError(err, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM)) return err.context.code;
  if (typeof err === "object") {
    const ie = (err as { InstructionError?: unknown }).InstructionError;
    if (Array.isArray(ie) && typeof ie[1] === "object" && ie[1] !== null) {
      const c = (ie[1] as { Custom?: unknown }).Custom;
      if (typeof c === "number" || typeof c === "bigint") return Number(c);
    }
    const fromCause = extractCustomErrorCode((err as { cause?: unknown }).cause, depth + 1);
    if (fromCause !== undefined) return fromCause;
    const logs = (err as { context?: { logs?: unknown } }).context?.logs;
    if (Array.isArray(logs)) {
      const c = extractCustomErrorCode(logs.join("\n"), depth + 1);
      if (c !== undefined) return c;
    }
  }
  const text = typeof err === "string" ? err : err instanceof Error ? err.message : "";
  const anchor = /Error Number: (\d+)/.exec(text);
  if (anchor) return Number(anchor[1]);
  const hex = /custom program error: 0x([0-9a-fA-F]+)/.exec(text);
  if (hex) return parseInt(hex[1] as string, 16);
  return undefined;
}

export interface CheckFailure {
  verified: false;
  error_code?: number;
  error_name?: string;
  message: string;
}

export function describeGateError(err: unknown): CheckFailure {
  const code = extractCustomErrorCode(err);
  const name = code === undefined ? undefined : gateErrorName(code);
  return {
    verified: false,
    ...(code !== undefined ? { error_code: code } : {}),
    ...(name ? { error_name: name } : {}),
    message: err instanceof Error ? err.message : String(err),
  };
}
