// "Use a sample": every zip in samples/, grouped by asset. Use runs it exactly like an upload;
// Download gets the real .zip, to inspect, tamper with and upload again.
import s from "./Console.module.css";

export interface SampleRow {
  file: string;
  group: string;
  label: string;
  note: string;
}

export function SampleList({ samples, disabled, onUse }: { samples: SampleRow[]; disabled: boolean; onUse: (file: string) => void }) {
  const groups = [...new Set(samples.map((x) => x.group))];
  if (!samples.length) {
    return <p className={s.muted}>No samples found. Run `pnpm fixtures` to build samples/.</p>;
  }
  return (
    <section className={s.samples} aria-labelledby="samples-title">
      <h2 id="samples-title" className={s.h3}>
        Use a sample
      </h2>
      {groups.map((g) => (
        <div key={g} className={s.sampleGroup}>
          <h3 className={s.groupName}>{g}</h3>
          <ul className={s.sampleList}>
            {samples
              .filter((x) => x.group === g)
              .map((x) => (
                <li key={x.file} className={s.sample}>
                  <span className={s.sampleText}>
                    <span className={s.sampleLabel}>{x.label}</span>
                    {x.note && <span className={s.sampleNote}>{x.note}</span>}
                  </span>
                  <button type="button" className={s.textBtn} onClick={() => onUse(x.file)} disabled={disabled} aria-label={`Use sample ${x.file}`}>
                    Use
                  </button>
                  <a className={s.textBtn} href={`/api/samples/${x.file}`} download={x.file} aria-label={`Download ${x.file}`}>
                    Download
                  </a>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
