// Stand-in for the subset of `inquest-report-v1` the publisher consumes.
// Swap for the zod schema from `packages/core` once it lands; keep the
// exported surface (parseReport, reportToFields, PublisherReport) stable.
import { z } from "zod";
import { ASSET_ID_RE, OVERALL_FAIL, OVERALL_PASS, OVERALL_REVIEW } from "./constants.js";
import { fromHex, U64_MAX } from "./bytes.js";
import type { AttestationFields } from "./encoder.js";

export const REPORT_SCHEMA_VERSION = "inquest-report-v1";

const hex64 = z.string().regex(/^[0-9a-f]{64}$/, "expected 64 lowercase hex chars");
const overall = z.enum(["PASS", "FAIL", "REVIEW"]);

/** Unix seconds: an integer, or an ISO-8601 UTC timestamp with whole seconds. */
const unixSeconds = z.union([
  z.number().int().safe(),
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, "expected YYYY-MM-DDTHH:MM:SSZ")
    .transform((s, ctx) => {
      const ms = Date.parse(s);
      if (Number.isNaN(ms) || new Date(ms).toISOString() !== s.replace("Z", ".000Z")) {
        ctx.addIssue({ code: "custom", message: `invalid timestamp ${s}` });
        return z.NEVER;
      }
      return ms / 1000;
    }),
]);

/** u64 minor units: decimal string (preferred, > 2^53 safe) or safe integer. */
const u64Minor = z
  .union([z.string().regex(/^(0|[1-9][0-9]*)$/), z.number().int().nonnegative().safe()])
  .transform((v, ctx) => {
    const n = BigInt(v);
    if (n > U64_MAX) {
      ctx.addIssue({ code: "custom", message: "total_minor exceeds u64" });
      return z.NEVER;
    }
    return n;
  });

const header = z.looseObject({
  schema_version: z.literal(REPORT_SCHEMA_VERSION),
  asset_id: z.string().regex(ASSET_ID_RE),
  overall,
});

const passBody = z.looseObject({
  tier: z.number().int().min(1).max(4),
  checks_bitmap: z.number().int().min(0).max(0xffff_ffff),
  nav: z.looseObject({
    currency: z.string().regex(/^[A-Z]{3}$/),
    total_minor: u64Minor,
  }),
  as_of: unixSeconds,
  expires_at: unixSeconds,
  method_version: z.string().min(1).max(64),
  evidence_root: hex64,
  inputs_hash: hex64,
  code_hash: z.string().regex(/^[0-9a-f]{40}$/, "expected 40-hex git commit"),
});

export interface PassReport {
  schema_version: typeof REPORT_SCHEMA_VERSION;
  asset_id: string;
  overall: "PASS";
  tier: number;
  checks_bitmap: number;
  nav: { currency: string; total_minor: bigint };
  as_of: number;
  expires_at: number;
  method_version: string;
  evidence_root: string;
  inputs_hash: string;
  code_hash: string;
}

export interface NonPassReport {
  schema_version: typeof REPORT_SCHEMA_VERSION;
  asset_id: string;
  overall: "FAIL" | "REVIEW";
}

export type PublisherReport = PassReport | NonPassReport;

export class ReportError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "ReportError";
  }
}

/**
 * Validate a report. Unknown schema_version is refused. Only PASS reports
 * need (and are checked for) the attested fields; FAIL/REVIEW only revoke.
 */
export function parseReport(input: unknown): PublisherReport {
  if (typeof input === "object" && input !== null && "schema_version" in input) {
    const v = (input as { schema_version: unknown }).schema_version;
    if (v !== REPORT_SCHEMA_VERSION) throw new ReportError(`unknown schema_version ${JSON.stringify(v)}`);
  }
  const h = header.safeParse(input);
  if (!h.success) throw new ReportError(`invalid report: ${z.prettifyError(h.error)}`);
  if (h.data.overall !== "PASS") {
    return { schema_version: REPORT_SCHEMA_VERSION, asset_id: h.data.asset_id, overall: h.data.overall };
  }
  const b = passBody.safeParse(input);
  if (!b.success) throw new ReportError(`invalid PASS report: ${z.prettifyError(b.error)}`);
  const d = b.data;
  if (d.expires_at <= 0) throw new ReportError("expires_at must be > 0 (expiry is never 0)");
  if (d.expires_at <= d.as_of) throw new ReportError("expires_at must be after as_of");
  return {
    schema_version: REPORT_SCHEMA_VERSION,
    asset_id: h.data.asset_id,
    overall: "PASS",
    tier: d.tier,
    checks_bitmap: d.checks_bitmap,
    nav: { currency: d.nav.currency, total_minor: d.nav.total_minor },
    as_of: d.as_of,
    expires_at: d.expires_at,
    method_version: d.method_version,
    evidence_root: d.evidence_root,
    inputs_hash: d.inputs_hash,
    code_hash: d.code_hash,
  };
}

export const OVERALL_CODE = { PASS: OVERALL_PASS, FAIL: OVERALL_FAIL, REVIEW: OVERALL_REVIEW } as const;

/** PASS report -> attestation fields + SAS expiry. */
export function reportToFields(r: PassReport): { fields: AttestationFields; expiry: bigint } {
  return {
    fields: {
      overall: OVERALL_CODE[r.overall],
      tier: r.tier,
      checks_bitmap: r.checks_bitmap,
      nav_total_minor: r.nav.total_minor,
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
