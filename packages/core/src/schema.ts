// The frozen contract (plan §3.1, §3.3). Every app imports these.
import { z } from "zod";

const hex32 = z.string().regex(/^[0-9a-f]{64}$/, "32-byte lowercase hex");
const sha256Hex = hex32;
const unixSecs = z.number().int().nonnegative();
const minor = z.number().int(); // integer minor units (paise); no floats

export const DocType = z.enum(["title", "appraisal", "insurance", "liabilities", "unit_register"]);

export const ManifestFile = z.object({
  name: z.string().min(1).regex(/^[A-Za-z0-9._-]+$/, "safe file name"),
  doc_type: DocType,
  sha256: sha256Hex,
});

export const Manifest = z.object({
  asset_id: z.string().min(1).max(64),
  asset_type: z.literal("real_estate"),
  currency: z.string().length(3),
  as_of: unixSecs,
  fx_rate_e8: z.number().int().positive(),
  declared: z.object({
    owner: z.string().min(1),
    liabilities_minor: minor.nonnegative(),
    units: z.number().int().positive(),
  }),
  files: z.array(ManifestFile).min(1),
});

export const CheckId = z.enum(["C01", "C02", "C03", "C04", "C05", "C06", "C07", "C08"]);
export const CheckStatus = z.enum([
  "verified",
  "failed",
  "not_checked",
  "source_unavailable",
  "manual_review",
]);
export const Tier = z.number().int().min(1).max(4);

export const CheckResult = z.object({
  id: CheckId,
  name: z.string(),
  status: CheckStatus,
  tier: Tier,
  required: z.boolean(),
  detail: z.string(),
});

export const Nav = z.object({
  currency: z.string().length(3),
  total_minor: minor,
  units: z.number().int().positive(),
  per_unit_minor: minor,
  remainder_minor: minor.nonnegative(),
  fx_rate_e8: z.number().int().positive(),
});

export const Overall = z.enum(["PASS", "FAIL", "REVIEW"]);

export const Report = z.object({
  schema_version: z.literal("inquest-report-v1"),
  asset_id: z.string(),
  asset_hash: hex32,
  pack_id: z.string(),
  overall: Overall,
  tier: Tier,
  checks_bitmap: z.number().int().min(0).max(0xffffffff),
  checks: z.array(CheckResult),
  nav: Nav,
  as_of: unixSecs,
  expires_at: unixSecs,
  method_version: z.literal("nav-v0.1"),
  evidence_root: hex32,
  inputs_hash: hex32,
  code_hash: z.string().regex(/^[0-9a-f]{7,40}$/, "git commit"),
  unresolved: z.array(z.string()),
});

export type Manifest = z.infer<typeof Manifest>;
export type ManifestFile = z.infer<typeof ManifestFile>;
export type CheckResult = z.infer<typeof CheckResult>;
export type CheckStatus = z.infer<typeof CheckStatus>;
export type Nav = z.infer<typeof Nav>;
export type Overall = z.infer<typeof Overall>;
export type Report = z.infer<typeof Report>;

export const EXPIRY_SECS = 90 * 24 * 60 * 60; // as_of + 90 days

/** JSON Schema for outside consumers (fixtures/report.schema.json). */
export const reportJsonSchema = () => z.toJSONSchema(Report);
