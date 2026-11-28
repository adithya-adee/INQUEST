import type { Report } from "@inquest/core";
import { ROW_WORD, checkCopy, rowState, type RowState } from "@/lib/shared/checks";
import { BlockedIcon, CheckIcon, NotCheckedIcon, PendingIcon, ReviewIcon, UnavailableIcon } from "../icons";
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

// Only `failed` is red. The three neutral states share a muted style and differ by icon and word.
const ROW_CLASS: Record<RowState, string | undefined> = {
  passed: s.ok,
  review: s.neutral,
  not_checked: s.neutral,
  unavailable: s.neutral,
  failed: s.bad,
};
const ROW_ICON: Record<RowState, typeof CheckIcon> = {
  passed: CheckIcon,
  review: ReviewIcon,
  not_checked: NotCheckedIcon,
  unavailable: UnavailableIcon,
  failed: BlockedIcon,
};

/**
 * Seven rows, plus one per optional check the report carries (C08 "Issuer signatures" when the
 * pack is signed). Before a run they list what will be checked; during the reveal each row fills
 * in, in order. Only a failed row is red and says what went wrong; manual_review, not_checked
 * and source_unavailable are neutral ("Needs review", "Not checked", "Source unavailable").
 * The report's detail is one click away.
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
          const state = rowState(check.status);
          const Icon = ROW_ICON[state];
          return (
            <li key={id} className={`${s.row} ${ROW_CLASS[state]} ${s.arrive}`}>
              <details className={s.details}>
                <summary className={s.summary}>
                  <Icon className={s.icon} />
                  <span className={s.label}>
                    {copy.label}
                    {state === "failed" && <span className={s.failedLine}>{copy.failed}</span>}
                  </span>
                  <span className={s.word}>{ROW_WORD[state]}</span>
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
