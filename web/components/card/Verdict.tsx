import type { Report } from "@inquest/core";
import { checkCopy, rowState } from "@/lib/shared/checks";
import { money } from "@/lib/shared/format";
import { BlockedIcon, CheckIcon } from "../icons";
import s from "./Verdict.module.css";

export function Verdict({ report, unit = "share" }: { report: Report; unit?: "share" | "unit" }) {
  const pass = report.overall === "PASS";
  // Only real failures are reasons; a "Needs review" check (manual_review) is not one.
  const failed = report.checks.filter((c) => rowState(c.status) === "failed");
  const { nav } = report;
  return (
    <div className={`${s.verdict} ${pass ? s.pass : s.fail}`}>
      <p className={s.word}>
        {pass ? <CheckIcon size={36} className={s.icon} /> : <BlockedIcon size={36} className={s.icon} />}
        {pass ? "Verified" : "Not verified"}
      </p>
      {pass ? (
        <dl className={s.figures}>
          <div>
            <dt>NAV</dt>
            <dd className="num">{money(nav.total_minor, nav.currency)}</dd>
          </div>
          <div>
            <dt>Per {unit}</dt>
            <dd className="num">{money(nav.per_unit_minor, nav.currency)}</dd>
          </div>
          <div>
            <dt>Evidence tier</dt>
            <dd className="num">{report.tier}</dd>
          </div>
        </dl>
      ) : (
        <p className={s.reason}>
          {failed.map((c) => checkCopy(c.name, c.id).failed).join(" ")} Nothing can be attested from this pack.
        </p>
      )}
    </div>
  );
}
