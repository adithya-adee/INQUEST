// NAV = appraised value - verified liabilities, integer paise (plan §3.4).
import type { CheckResult, Nav } from "@inquest/core";
import type { Pack } from "./ingest.js";
import { parseInrMinor } from "./util.js";
import { collectibleNavInputs } from "./collectible.js";

export interface NavResult { nav: Nav; inputs: Record<string, { value: number | null; verified: boolean }>; unresolved: string[] }

function realEstateNavInputs(p: Pack) {
  const f = (t: string, k: string) => p.files.find((x) => x.doc_type === t)?.fields[k];
  const unitsRaw = f("unit_register", "Total Units");
  return {
    value: parseInrMinor(f("appraisal", "Appraised Value")),
    liab: parseInrMinor(f("liabilities", "Total Outstanding")),
    units: unitsRaw && /^\d+$/.test(unitsRaw) ? Number(unitsRaw) : null,
  };
}

/** Same three NAV inputs and the same C0x coverage rules for every asset type; only the source documents differ. */
export function computeNav(p: Pack, checks: CheckResult[]): NavResult {
  const ok = (id: string) => checks.find((c) => c.id === id)?.status === "verified";
  const { value, liab, units } = p.manifest.asset_type === "collectible" ? collectibleNavInputs(p) : realEstateNavInputs(p);

  // An input counts only if the checks covering it are verified.
  const base = ok("C01") && ok("C02") && ok("C03") && ok("C07");
  const inputs = {
    appraised_value_minor: { value, verified: base && ok("C04") && value !== null },
    liabilities_minor: { value: liab, verified: base && ok("C06") && liab !== null },
    units: { value: units, verified: base && units !== null },
  };
  const unresolved = Object.entries(inputs).filter(([, v]) => !v.verified).map(([k]) => `N:${k}`).sort();

  const u = units && units > 0 ? units : p.manifest.declared.units;
  const total = (value ?? 0) - (liab ?? 0);
  const perUnit = Math.floor(total / u);
  return {
    nav: {
      currency: p.manifest.currency, total_minor: total, units: u,
      per_unit_minor: perUnit, remainder_minor: total - perUnit * u, fx_rate_e8: p.manifest.fx_rate_e8,
    },
    inputs, unresolved,
  };
}
