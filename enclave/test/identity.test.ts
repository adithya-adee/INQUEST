import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toHex } from "@inquest/publisher";
import {
  BINDING_DOMAIN,
  DERIVATION_ALGORITHM,
  DERIVATION_PATH,
  DERIVATION_PURPOSE,
  PLATFORM_INTEL_TDX,
  bindingReportData,
  createIdentity,
  pubkeyBytes,
  signerFromSeed,
} from "../src/index.js";
import { CODE_HASH, DEV_ROOTS, SIM, memoryQe, mockDstack, testSeed } from "./helpers.js";

const PUB = new Uint8Array(32).fill(9);

describe("report_data binding", () => {
  it("is SHA-512(domain || pubkey || utf8(code_hash)), 64 bytes", () => {
    const rd = bindingReportData(PUB, CODE_HASH);
    const want = createHash("sha512").update(BINDING_DOMAIN).update(PUB).update(CODE_HASH).digest("hex");
    expect(rd).toHaveLength(64);
    expect(toHex(rd)).toBe(want);
  });

  it("changes when the pubkey changes", () => {
    const other = PUB.slice();
    other[0] = 0;
    expect(toHex(bindingReportData(other, CODE_HASH))).not.toBe(toHex(bindingReportData(PUB, CODE_HASH)));
  });

  it("changes when the code_hash changes", () => {
    const other = CODE_HASH.slice(0, -1) + "0";
    expect(toHex(bindingReportData(PUB, other))).not.toBe(toHex(bindingReportData(PUB, CODE_HASH)));
  });

  it.each(["", "BD8E8F51FE1EC51689120973243395CB18CA53BF", CODE_HASH + "0", CODE_HASH.slice(1), "z".repeat(40)])(
    "rejects code_hash %j",
    (h) => {
      expect(() => bindingReportData(PUB, h)).toThrow(/INQUEST_CODE_HASH/);
    },
  );

  it("rejects a pubkey that is not 32 bytes", () => {
    expect(() => bindingReportData(new Uint8Array(33), CODE_HASH)).toThrow(/32 bytes/);
  });
});

describe("signer derivation", () => {
  it("is deterministic for the same key response", async () => {
    const a = await signerFromSeed(testSeed());
    const b = await signerFromSeed(testSeed());
    expect(a.address).toBe(b.address);
    expect(pubkeyBytes(a)).toHaveLength(32);
  });

  it("differs for a different key", async () => {
    expect((await signerFromSeed(testSeed(1))).address).not.toBe((await signerFromSeed(testSeed(2))).address);
  });

  it.each([0, 16, 31, 33, 64])("rejects a %d-byte key", async (n) => {
    await expect(signerFromSeed(new Uint8Array(n))).rejects.toThrow(/32-byte Ed25519 seed/);
  });
});

describe("createIdentity", () => {
  it("asks dstack for the publisher key and a quote over the binding", async () => {
    const { client, calls } = mockDstack();
    const id = await createIdentity(client, CODE_HASH);
    expect(calls.getKey).toEqual([[DERIVATION_PATH, DERIVATION_PURPOSE, DERIVATION_ALGORITHM]]);
    expect(calls.getQuote).toHaveLength(1);
    expect(toHex(calls.getQuote[0]!)).toBe(toHex(bindingReportData(pubkeyBytes(id.signer), CODE_HASH)));

    const a = id.attestation;
    expect(a.pubkey).toBe(id.signer.address);
    expect(a.code_hash).toBe(CODE_HASH);
    expect(a.report_data_hex).toBe(toHex(calls.getQuote[0]!));
    expect(a.platform).toBe(PLATFORM_INTEL_TDX);
    expect(a.measurement_hex).toBe(SIM.measurement_hex); // RTMR3 unchanged by report_data
    expect(a.event_log).toBe(SIM.event_log);
    expect(a.doc_hash_hex).toBe(createHash("sha256").update(Buffer.from(a.quote_hex, "hex")).digest("hex"));
  });

  it("with a Quoting Service, serves its signed quote and names the chain root", async () => {
    const id = await createIdentity(mockDstack().client, CODE_HASH, { qe: memoryQe });
    expect(id.attestation.trust_root_fingerprint).toBe(DEV_ROOTS[0]!.fingerprint);
    expect(id.attestation.measurement_hex).toBe(SIM.measurement_hex);
    expect(id.quote.padding).toBe(0);
  });

  it("refuses a Quoting Service that alters the TD report body", async () => {
    const evil = {
      sign: async (q: Uint8Array) => {
        const out = await memoryQe.sign(q);
        out[200] = (out[200] ?? 0) ^ 1;
        return out;
      },
    };
    await expect(createIdentity(mockDstack().client, CODE_HASH, { qe: evil })).rejects.toThrow(/changed the quote/);
  });

  it("refuses a quote whose report_data is not the binding", async () => {
    await expect(createIdentity(mockDstack(testSeed(), { corrupt: true }).client, CODE_HASH)).rejects.toThrow(
      /not the requested binding/,
    );
  });

  it("refuses a missing or malformed INQUEST_CODE_HASH before touching dstack", async () => {
    const { client, calls } = mockDstack();
    await expect(createIdentity(client, "")).rejects.toThrow(/INQUEST_CODE_HASH/);
    expect(calls.getKey).toHaveLength(0);
  });

  it("refuses a dstack key that is not 32 bytes", async () => {
    await expect(createIdentity(mockDstack(new Uint8Array(64)).client, CODE_HASH)).rejects.toThrow(/32-byte/);
  });
});
