// The `inquest-report-v1` zod schema from @inquest/core (single source of truth).
// Imported by file path rather than the package root: core's index also pulls in
// merkle.ts, which does not compile under the stricter tsconfig used by publisher
// and cli (noUncheckedIndexedAccess). Switch to `from "@inquest/core"` once core is
// strict-clean or exports a "./schema" subpath.
export { Report } from "../../packages/core/src/schema.js";
export type { Report as CoreReport } from "../../packages/core/src/schema.js";
