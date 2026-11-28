// `inquest-report-v1` as the publisher consumes it. Shape and types come from
// the zod `Report` in `@inquest/core` (single source of truth); on top of that
// the publisher applies its own stricter rules before anything reaches the chain.
import { Report, type CoreReport } from "./core.js";
import { z } from "zod";
import { ASSET_ID_RE, OVERALL_FAIL, OVERALL_PASS, OVERALL_REVIEW } from "./constants.js";
import { fromHex, toHex, U64_MAX } from "./bytes.js";
import type { AttestationFields } from "./encoder.js";
import { assetHash } from "./derive.js";

export const REPORT_SCHEMA_VERSION = "inquest-report-v1";

export type PassReport = CoreReport & { overall: "PASS" };

/**
 * FAIL / REVIEW only revoke, so they are validated by a minimal header: nothing
 * else in the report may block a revocation (a stale PASS must never stay on
 * chain because, say, method_version or nav changed shape upstream).
 */
const NonPassHeader = z.object({
  schema_version: z.literal(REPORT_SCHEMA_VERSION),
  pack_id: z.string().min(1),
  asset_id: z.string(),
  overall: z.enum(["FAIL", "REVIEW"]),
});
export type NonPassReport = z.infer<typeof NonPassHeader>;
export type PublisherReport = PassReport | NonPassReport;

export class ReportError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "ReportError";
  }
}

const CODE_HASH_RE = /^[0-9a-f]{40}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

/**
 * Validate a report: unknown schema_version refused, then core's `Report`
 * schema, then the publisher's rules. Rules that only matter for encoding an
 * attestation apply to PASS only; FAIL/REVIEW only revoke, so e.g. a negative
 * NAV must not block a revocation.
 */
export function parseReport(input: unknown): PublisherReport {
  if (typeof input === "object" && input !== null && "schema_version" in input) {
    const v = (input as { schema_version: unknown }).schema_version;
    if (v !== REPORT_SCHEMA_VERSION) throw new ReportError(`unknown schema_version ${JSON.stringify(v)}`);
  }
  // Revocation path: minimal header only (see NonPassHeader).
  const overall = typeof input === "object" && input !== null ? (input as { overall?: unknown }).overall : undefined;
  if (overall === "FAIL" || overall === "REVIEW") {
    const h = NonPassHeader.safeParse(input);
    if (!h.success) throw new ReportError(`invalid report header: ${z.prettifyError(h.error)}`);
    // asset_id drives the attestation address, so the charset rule still applies.
    if (!ASSET_ID_RE.test(h.data.asset_id)) {
      throw new ReportError(`asset_id fails charset rule: ${JSON.stringify(h.data.asset_id)}`);
    }
    return h.data;
  }

  const parsed = Report.safeParse(input);
  if (!parsed.success) throw new ReportError(`invalid report: ${z.prettifyError(parsed.error)}`);
  const r = parsed.data;
  if (r.overall !== "PASS") throw new ReportError(`unexpected overall ${JSON.stringify(r.overall)}`);

  if (!ASSET_ID_RE.test(r.asset_id)) throw new ReportError(`asset_id fails charset rule: ${JSON.stringify(r.asset_id)}`);
  // The report field must be the exact seed the attestation address is derived from.
  if (r.asset_hash !== toHex(assetHash(r.asset_id))) {
    throw new ReportError('asset_hash does not match SHA-256("inquest:asset:v1" || asset_id)');
  }

  const total = BigInt(r.nav.total_minor);
  if (total < 0n) throw new ReportError(`nav.total_minor is negative (${total}); refusing to encode it as u64`);
  if (total > U64_MAX) throw new ReportError("nav.total_minor exceeds u64");
  if (r.tier < 1 || r.tier > 4) throw new ReportError(`tier must be 1..4, got ${r.tier}`);
  if (r.expires_at <= r.as_of) throw new ReportError("expires_at must be after as_of");
  if (fromHex(r.evidence_root).length !== 32) throw new ReportError("evidence_root must be 32 bytes");
  if (fromHex(r.inputs_hash).length !== 32) throw new ReportError("inputs_hash must be 32 bytes");
  if (!CODE_HASH_RE.test(r.code_hash)) throw new ReportError("code_hash must be a full 40-hex git commit");
  if (!CURRENCY_RE.test(r.nav.currency)) {
    throw new ReportError(`nav.currency must be ISO 4217 (A-Z), got ${JSON.stringify(r.nav.currency)}`);
  }
  return r as PassReport;
}

export const OVERALL_CODE = { PASS: OVERALL_PASS, FAIL: OVERALL_FAIL, REVIEW: OVERALL_REVIEW } as const;

/** PASS report -> attestation fields + SAS expiry. */
export function reportToFields(r: PassReport): { fields: AttestationFields; expiry: bigint } {
  return {
    fields: {
      overall: OVERALL_CODE[r.overall],
      tier: r.tier,
      checks_bitmap: r.checks_bitmap,
      nav_total_minor: BigInt(r.nav.total_minor),
      as_of: BigInt(r.as_of),
      evidence_root: fromHex(r.evidence_root),
      inputs_hash: fromHex(r.inputs_hash),
      asset_id: r.asset_id,
      code_hash: r.code_hash,
      nav_currency: r.nav.currency,
      method_version: r.method_version,
    },
    expiry: BigInt(r.expires_at),
  };
}
