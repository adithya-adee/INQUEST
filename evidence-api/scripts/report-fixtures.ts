// The committed report fixtures, listed in fixtures/report-fixtures.json (data, not code, so adding
// one doesn't make the tree dirty for make-reports). Shared by make-reports.ts and validate-fixtures.ts.
import { readFileSync } from "node:fs";

export interface ReportFixture { pack: string; file: string; overall: "PASS" | "FAIL" | "REVIEW" }

export const REPORT_FIXTURES: readonly ReportFixture[] =
  JSON.parse(readFileSync(new URL("../../fixtures/report-fixtures.json", import.meta.url), "utf8")).fixtures;

/** Every report fixture uses this pack_id and pack_secret (32 bytes of 0x07). */
export const FIXTURE_OPTS = { packId: "pk_fixture", packSecret: Buffer.alloc(32, 7) };
