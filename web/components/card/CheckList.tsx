import type { Report } from "@inquest/core";
import { checkCopy } from "@/lib/shared/checks";
import { BlockedIcon, CheckIcon, PendingIcon } from "../icons";
import s from "./CheckList.module.css";

const SLOTS = ["C01", "C02", "C03", "C04", "C05", "C06", "C07"];
const COLLECTIBLE_NAMES = [
  "transit_integrity",
  "owner_match",
  "certificate_match",
  "price_fresh",
  "vault_insurance_valid",
  "lien_match",
  "share_register_match",
];

/**
 * Seven rows. Before a run they list what will be checked; during the reveal each row
 * fills in, in order; a failed row says what went wrong, with the report's detail one
 * click away.
 */
export function CheckList({
  report,
  revealed,
  running,
  runMs,
  names = COLLECTIBLE_NAMES,
}: {
  report: Report | null;
  revealed: number;
  running: boolean;
  runMs: number | null;
  names?: readonly string[];
}) {
  const rows = report
    ? report.checks.map((c, i) => ({ id: c.id, name: c.name, check: i < revealed ? c : null }))
    : SLOTS.map((id, i) => ({ id, name: names[i] ?? id, check: null }));

  return (
    <section className={s.wrap} aria-labelledby="checks-title">
      <div className={s.head}>
        <h2 id="checks-title" className={s.h2}>
          Checks
        </h2>
        <p className={s.status} aria-live="polite">
          {running ? "Reading documents…" : runMs !== null ? <>Checked in <span className="tnum">{runMs}</span> ms. Results paced for viewing.</> : null}
        </p>
      </div>
      <ol className={s.list}>
        {rows.map(({ id, name, check }) => {
          const copy = checkCopy(name, id);
          if (!check) {
            return (
              <li key={id} className={`${s.row} ${s.pending}`}>
                <PendingIcon className={s.icon} />
                <span className={s.label}>{copy.label}</span>
                <span className={s.word}>{report ? "" : "Not checked"}</span>
              </li>
            );
          }
          const ok = check.status === "verified";
          return (
            <li key={id} className={`${s.row} ${ok ? s.ok : s.bad} ${s.arrive}`}>
              <details className={s.details}>
                <summary className={s.summary}>
                  {ok ? <CheckIcon className={s.icon} /> : <BlockedIcon className={s.icon} />}
                  <span className={s.label}>
                    {copy.label}
                    {!ok && <span className={s.failedLine}>{copy.failed}</span>}
                  </span>
                  <span className={s.word}>{ok ? "Passed" : "Failed"}</span>
                </summary>
                <p className={s.detail}>
                  <span className={s.detailId}>{check.id}</span> {check.detail}
                </p>
              </details>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
