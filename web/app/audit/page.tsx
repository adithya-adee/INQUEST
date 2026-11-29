// Auditor: the assets with an inspected pack this session.
import Link from "next/link";
import { Header } from "@/components/Header";
import { assetById } from "@/lib/shared/catalog";
import { webConfig } from "@/lib/server/config";
import { sourceLabel, store } from "@/lib/server/state";
import s from "./audit.module.css";

export const dynamic = "force-dynamic";

export default async function AuditIndex() {
  const list = [...(await store(webConfig()).list())]
    .flatMap(([assetId, st]) => (st.latest ? [{ assetId, ...st.latest }] : []))
    .sort((a, b) => a.assetId.localeCompare(b.assetId));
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
              <li key={p.assetId}>
                <Link href={`/audit/${encodeURIComponent(p.assetId)}`}>{assetById(p.assetId)?.name ?? p.assetId}</Link>{" "}
                <span className={s.indexMeta}>
                  <code>{p.assetId}</code>, latest pack {sourceLabel(p.source)} ({p.overall})
                </span>
              </li>
            ))}
          </ul>
        )}
      </main>
    </>
  );
}
