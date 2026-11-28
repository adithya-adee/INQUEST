import { describe, expect, it } from "vitest";
import { address } from "@solana/kit";
import type { AttestationView } from "@/lib/shared/chain-types";
import { liveStamp, stampState } from "@/lib/shared/stamp";
import { TeeUnavailable, teeView } from "@/lib/server/chain/tee";

const att = (p: Partial<AttestationView> = {}): AttestationView => ({
  mode: "chain",
  assetId: "INQ-CL-2026-0001",
  address: "x",
  overall: "PASS",
  tier: 3,
  checksBitmap: 127,
  navTotalMinor: "4800000",
  navCurrency: "USD",
  asOf: 1000,
  expiry: 2000,
  evidenceRoot: "00",
  inputsHash: "00",
  codeHash: "0".repeat(40),
  ...p,
});

describe("stamp state, as the marketplace reads it", () => {
  it("verified: exists, not expired, PASS", () => {
    expect(stampState(att(), false, 1500)).toBe("verified");
    expect(liveStamp(att(), 1500)).not.toBeNull();
  });
  it("expired at or after expiry", () => {
    expect(stampState(att(), false, 2000)).toBe("expired");
    expect(liveStamp(att(), 2000)).toBeNull();
  });
  it("not passing", () => {
    expect(stampState(att({ overall: "FAIL" }), false, 1500)).toBe("not_passing");
    expect(liveStamp(att({ overall: "REVIEW" }), 1500)).toBeNull();
  });
  it("none, or revoked when a FAIL closed it this session", () => {
    expect(stampState(null, false, 1500)).toBe("none");
    expect(stampState(null, true, 1500)).toBe("revoked");
  });
});

describe("teeView", () => {
  const GATE = address("J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG");
  const RECORD = "11111111111111111111111111111111";
  const body = {
    pubkey: "Enc1aveKey",
    code_hash: "a".repeat(40),
    platform: 5,
    measurement_hex: "ab".repeat(48),
    doc_hash_hex: "cd".repeat(32),
    trust_root_fingerprint: "sha256:14e0",
  };
  const ok = (async () => Response.json(body)) as unknown as typeof fetch;

  it("reports the enclave's claims, the record on the gate and the honest local note", async () => {
    const v = await teeView(
      { url: "http://127.0.0.1:8787", token: "t".repeat(16) },
      { cluster: "localnet", gate: GATE, rpc: { getAccount: async () => ({ owner: GATE, data: new Uint8Array() }) }, record: RECORD, expectedPubkey: "Enc1aveKey", fetch: ok },
    );
    expect(v).toMatchObject({ pubkey: "Enc1aveKey", platform: 5, record: { address: RECORD, onChain: true }, pubkeyMatchesStack: true });
    expect(v.trustNote).toMatch(/local dev root/);
    expect(v.trustNote).not.toMatch(/verified by Intel/i);
  });

  it("a record owned by another program, or a different key, is reported as such", async () => {
    const v = await teeView(
      { url: "http://e", token: "t".repeat(16) },
      { cluster: "localnet", gate: GATE, rpc: { getAccount: async () => ({ owner: address(RECORD), data: new Uint8Array() }) }, record: RECORD, expectedPubkey: "Other", fetch: ok },
    );
    expect(v.record?.onChain).toBe(false);
    expect(v.pubkeyMatchesStack).toBe(false);
  });

  it("an unreachable enclave is TeeUnavailable", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(teeView({ url: "http://e", token: "t" }, { cluster: "localnet", gate: GATE, rpc: { getAccount: async () => null }, fetch: down })).rejects.toBeInstanceOf(TeeUnavailable);
  });
});
