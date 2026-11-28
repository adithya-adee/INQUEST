// Auditor: the assets with an inspected pack this session.
import Link from "next/link";
import { Header } from "@/components/Header";
import { assetById } from "@/lib/shared/catalog";
import { packs, sourceLabel } from "@/lib/server/state";
import s from "./audit.module.css";

export const dynamic = "force-dynamic";

export default function AuditIndex() {
  const list = [...packs().values()].sort((a, b) => a.report.asset_id.localeCompare(b.report.asset_id));
  return (
    <>
      <Header current="audit" />
      <main className={s.empty}>
        <h1 className={`display ${s.title}`}>Auditor</h1>
        <p>
          Check any record of an asset&apos;s latest evidence pack against the root stamped on Solana, or replay the whole verification
          from the documents.
        </p>
        {list.length === 0 ? (
          <p>
            Nothing has been inspected yet. <Link href="/console">Inspect a pack in the Console</Link> first.
          </p>
        ) : (
          <ul className={s.index}>
            {list.map((p) => (
              <li key={p.report.asset_id}>
                <Link href={`/audit/${encodeURIComponent(p.report.asset_id)}`}>{assetById(p.report.asset_id)?.name ?? p.report.asset_id}</Link>{" "}
                <span className={s.indexMeta}>
                  <code>{p.report.asset_id}</code>, latest pack {sourceLabel(p.source)} ({p.report.overall})
                </span>
              </li>
            ))}
          </ul>
        )}
      </main>
    </>
  );
}
