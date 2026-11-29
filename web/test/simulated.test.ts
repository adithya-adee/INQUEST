import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createKeyPairSignerFromPrivateKeyBytes } from "@solana/kit";
import {
  createAttestationIx,
  deriveWith,
  encodeAttestationData,
  parseReport,
  reportToFields,
  type AttestationFields,
  type PassReport,
} from "@inquest/publisher";
import { SimulatedAdapter, simContext } from "@/lib/server/chain/simulated";
import type { WebConfig } from "@/lib/server/config";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));
const PASS = fixture("report_collectible_pass.json");
const FAIL = fixture("report_collectible_fail_c03.json");
const ASSET = "INQ-CL-2026-0001";
const AS_OF = 1795824000;

const cfg: WebConfig = { evidenceApiUrl: "http://api.test", apiKey: "k", chain: "simulated", publish: "direct", state: "memory", repoRoot: "." };

/** An adapter whose evidence API serves `reports[packId]`, with the clock at `now`. */
function setup(now = AS_OF + 3600) {
  const reports: Record<string, unknown> = { pass: PASS, fail: FAIL };
  const seen: string[] = [];
  const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    seen.push(u);
    expect((init?.headers as Record<string, string>)["x-api-key"]).toBe("k");
    const id = /\/packs\/([^/]+)\/report$/.exec(u)?.[1] ?? "";
    const body = reports[id];
    // A real API returns the report of the pack asked for; the publisher refuses any other pack_id.
    return body ? Response.json({ ...(body as object), pack_id: id }) : new Response("{}", { status: 404 });
  }) as typeof fetch;
  const adapter = new SimulatedAdapter(cfg, () => now, fakeFetch);
  return { adapter, seen };
}

/** Write an attestation directly, bypassing reconcile, to reach checks reconcile never produces. */
async function plant(adapter: SimulatedAdapter, patch: Partial<AttestationFields>, opts: { expiry?: bigint; foreignSigner?: boolean } = {}) {
  const ctx = await simContext();
  const { fields, expiry } = reportToFields(parseReport(PASS) as PassReport);
  const d = await deriveWith(ASSET, ctx.credential, ctx.schema, ctx.gate);
  const signer = opts.foreignSigner
    ? (await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(9))).address
    : ctx.publisher;
  await adapter.sas.send([
    createAttestationIx({
      payer: signer,
      signer,
      credential: ctx.credential,
      schema: ctx.schema,
      attestation: d.attestation,
      nonce: d.asset_pda,
      data: encodeAttestationData({ ...fields, ...patch }),
      expiry: opts.expiry ?? expiry,
    }),
  ]);
}

describe("simulated publish (real reconcile, in-memory SAS)", () => {
  it("pulls the report from the API by pack id, with the API key", async () => {
    const { adapter, seen } = setup();
    await adapter.publish("pass");
    expect(seen).toEqual(["http://api.test/packs/pass/report"]);
  });

  it("creates, then reports unchanged, then revokes on a FAIL report", async () => {
    const { adapter } = setup();
    const first = await adapter.publish("pass");
    expect(first).toMatchObject({ mode: "simulated", action: "create", signatures: [] });
    expect((await adapter.publish("pass")).action).toBe("unchanged");
    expect((await adapter.publish("fail")).action).toBe("revoke");
    expect(await adapter.getAttestation(ASSET)).toBeNull();
    expect((await adapter.publish("fail")).action).toBe("noop");
  });

  it("reads back the attested fields", async () => {
    const { adapter } = setup();
    await adapter.publish("pass");
    const att = await adapter.getAttestation(ASSET);
    expect(att).toMatchObject({ assetId: ASSET, overall: "PASS", tier: 3, checksBitmap: 127, navTotalMinor: "4800000", navCurrency: "USD" });
  });

  it("reset clears the simulated chain", async () => {
    const { adapter } = setup();
    await adapter.publish("pass");
    await adapter.reset();
    expect(await adapter.getAttestation(ASSET)).toBeNull();
  });
});

describe("simulated require_verified", () => {
  const blocked = async (adapter: SimulatedAdapter, asset = ASSET) => {
    const r = await adapter.checkGate(asset);
    if (r.ok) throw new Error("expected the gate to block");
    return r.error;
  };

  it("allows a published PASS", async () => {
    const { adapter } = setup();
    await adapter.publish("pass");
    expect(await adapter.checkGate(ASSET)).toMatchObject({ ok: true, mode: "simulated", signature: null });
  });

  it("InvalidAssetId", async () => {
    const { adapter } = setup();
    expect(await blocked(adapter, "inq-lowercase")).toBe("InvalidAssetId");
  });

  it("AttestationMissing before publish and after a FAIL revokes", async () => {
    const { adapter } = setup();
    expect(await blocked(adapter)).toBe("AttestationMissing");
    await adapter.publish("pass");
    await adapter.publish("fail");
    expect(await adapter.checkGate(ASSET)).toMatchObject({ ok: false, error: "AttestationMissing", code: 6000 });
  });

  it("UntrustedIssuer for a signer other than the publisher", async () => {
    const { adapter } = setup();
    await plant(adapter, {}, { foreignSigner: true });
    expect(await blocked(adapter)).toBe("UntrustedIssuer");
  });

  it("Expired past expiry", async () => {
    const { adapter } = setup(AS_OF + 3600);
    await plant(adapter, {}, { expiry: BigInt(AS_OF + 60) });
    expect(await blocked(adapter)).toBe("Expired");
  });

  it("Stale when as_of is older than max_age", async () => {
    const { adapter } = setup(AS_OF + 3600);
    await plant(adapter, { as_of: BigInt(AS_OF - 91 * 86400) });
    expect(await blocked(adapter)).toBe("Stale");
  });

  it("AssetMismatch when the data names another asset", async () => {
    const { adapter } = setup();
    await plant(adapter, { asset_id: "INQ-CL-2026-0002" });
    expect(await blocked(adapter)).toBe("AssetMismatch");
  });

  it("ChecksNotPassed for a missing required check", async () => {
    const { adapter } = setup();
    await plant(adapter, { checks_bitmap: 123 });
    expect(await blocked(adapter)).toBe("ChecksNotPassed");
  });
});
