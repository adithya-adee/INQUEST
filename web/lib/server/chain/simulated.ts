// Simulated chain adapter. Publish runs the real publisher (fetchReport + reconcile) against
// an in-memory SAS; checkGate runs require_verified's checks in the contract's order
// (docs/contract/onchain-v1.md §7) over the same account bytes. Nothing is sent to any chain,
// and every result says mode "simulated".
import "server-only";
import { createKeyPairSignerFromPrivateKeyBytes, type Address } from "@solana/kit";
import {
  GATE_PROGRAM_ID,
  OVERALL_PASS,
  credentialAddress,
  decodeAttestationAccount,
  decodeAttestationData,
  deriveWith,
  fetchReport,
  isValidAssetId,
  reconcile,
  schemaAddress,
  toHex,
  type AttestationFields,
  type PublisherContext,
} from "@inquest/publisher";
import { gateErrorName } from "@inquest/cli";
import type { AttestationView, GateView, PublishView } from "@/lib/shared/chain-types";
import type { WebConfig } from "../config";
import type { ChainAdapter } from "./adapter";
import { SimulatedSas } from "./sim-sas";

/** Gate config the simulation enforces; matches the demo's init_config. */
export const SIM_GATE_CONFIG = {
  maxTier: 4,
  requiredBitmap: 0b111_1111,
  maxAgeSecs: 90 * 24 * 3600,
  maxFutureSkewSecs: 300,
} as const;

const OVERALL = { 1: "PASS", 2: "FAIL", 3: "REVIEW" } as const;

export class GateFailure extends Error {
  constructor(readonly code: number) {
    super(gateErrorName(code) ?? `gate error ${code}`);
  }
}

interface SimContext extends PublisherContext {
  gate: Address;
}

let ctxPromise: Promise<SimContext> | undefined;

/** Deterministic simulated publisher/credential/schema, so addresses are stable across restarts. */
export function simContext(): Promise<SimContext> {
  ctxPromise ??= (async () => {
    const signer = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(7));
    const credential = await credentialAddress(signer.address);
    return { publisher: signer.address, credential, schema: await schemaAddress(credential), gate: GATE_PROGRAM_ID };
  })();
  return ctxPromise;
}

/** require_verified, in order. Throws GateFailure with the gate's error code. */
export async function simulateRequireVerified(
  sas: SimulatedSas,
  ctx: SimContext,
  assetId: string,
  nowSecs: number,
): Promise<void> {
  if (!isValidAssetId(assetId)) throw new GateFailure(6009); // InvalidAssetId
  const d = await deriveWith(assetId, ctx.credential, ctx.schema, ctx.gate);
  const acc = await sas.getAccount(d.attestation);
  if (!acc) throw new GateFailure(6000); // AttestationMissing
  let header;
  try {
    header = decodeAttestationAccount(acc.data);
  } catch {
    throw new GateFailure(6008); // MalformedAttestation
  }
  if (header.credential !== ctx.credential || header.schema !== ctx.schema || header.signer !== ctx.publisher) {
    throw new GateFailure(6002); // UntrustedIssuer
  }
  let f: AttestationFields;
  try {
    f = decodeAttestationData(header.data);
  } catch {
    throw new GateFailure(6008);
  }
  const now = BigInt(nowSecs);
  if (header.expiry === 0n || now > header.expiry) throw new GateFailure(6003); // Expired
  if (now - f.as_of > BigInt(SIM_GATE_CONFIG.maxAgeSecs) || f.as_of > now + BigInt(SIM_GATE_CONFIG.maxFutureSkewSecs)) {
    throw new GateFailure(6004); // Stale
  }
  if (f.asset_id !== assetId) throw new GateFailure(6005); // AssetMismatch
  const req = SIM_GATE_CONFIG.requiredBitmap;
  if (f.overall !== OVERALL_PASS || f.tier < 1 || f.tier > SIM_GATE_CONFIG.maxTier || (f.checks_bitmap & req) !== req) {
    throw new GateFailure(6006); // ChecksNotPassed
  }
}

export class SimulatedAdapter implements ChainAdapter {
  readonly mode = "simulated" as const;
  readonly sas = new SimulatedSas();

  constructor(
    private readonly cfg: WebConfig,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {}

  async publish(packId: string): Promise<PublishView> {
    const report = await fetchReport(packId, {
      baseUrl: this.cfg.evidenceApiUrl,
      apiKey: this.cfg.apiKey,
      fetch: this.fetchImpl,
    });
    const r = await reconcile(report, await simContext(), this.sas);
    return { mode: this.mode, assetId: r.asset_id, action: r.action, attestation: r.attestation, signatures: [] };
  }

  async getAttestation(assetId: string): Promise<AttestationView | null> {
    const ctx = await simContext();
    const d = await deriveWith(assetId, ctx.credential, ctx.schema, ctx.gate);
    const acc = await this.sas.getAccount(d.attestation);
    if (!acc) return null;
    const h = decodeAttestationAccount(acc.data);
    const f = decodeAttestationData(h.data);
    return {
      mode: this.mode,
      assetId: f.asset_id,
      address: d.attestation,
      overall: OVERALL[f.overall as 1 | 2 | 3] ?? "REVIEW",
      tier: f.tier,
      checksBitmap: f.checks_bitmap,
      navTotalMinor: f.nav_total_minor.toString(),
      navCurrency: f.nav_currency,
      asOf: Number(f.as_of),
      expiry: Number(h.expiry),
      evidenceRoot: toHex(f.evidence_root),
      inputsHash: toHex(f.inputs_hash),
      codeHash: f.code_hash,
    };
  }

  async checkGate(assetId: string): Promise<GateView> {
    const ctx = await simContext();
    const base = { mode: this.mode, assetId, program: ctx.gate, signature: null };
    try {
      await simulateRequireVerified(this.sas, ctx, assetId, this.now());
      return { ...base, ok: true };
    } catch (e) {
      if (!(e instanceof GateFailure)) throw e;
      return { ...base, ok: false, code: e.code, error: e.message };
    }
  }

  async reset(): Promise<void> {
    this.sas.clear();
  }
}
