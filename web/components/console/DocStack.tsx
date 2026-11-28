// For an asset the demo has no slab or plot for: the pack itself, as a fanned stack of cream sheets,
// one per document with its name and the start of its fingerprint. If C01 (files arrived intact)
// failed, the sheets it names get a chili edge.
import type { Report } from "@inquest/core";
import s from "./Console.module.css";

export function DocStack({ assetId, documents, report }: { assetId: string; documents: { name: string; fingerprint: string }[]; report: Report | null }) {
  const c01 = report?.checks.find((c) => c.id === "C01");
  const broken = (name: string) => c01?.status === "failed" && c01.detail.includes(name);
  return (
    <figure className={s.stack} aria-label={`Evidence pack for ${assetId}: ${documents.length} documents`}>
      <figcaption className={s.stackId}>
        <code>{assetId}</code>
      </figcaption>
      <ul className={s.sheets}>
        {documents.map((d, i) => (
          <li key={d.name} className={`${s.sheet} ${broken(d.name) ? s.sheetBad : ""}`} style={{ ["--i" as string]: i }}>
            <span className={s.sheetName}>{d.name}</span>
            <code className={s.sheetHash}>{d.fingerprint}</code>
          </li>
        ))}
      </ul>
    </figure>
  );
}
