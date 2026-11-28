// "Assets on Solana": one quiet table, each asset's stamp as read from the chain.
import Link from "next/link";
import type { AssetRow } from "@/lib/shared/chain-types";
import { BlockedIcon, CheckIcon } from "../icons";
import s from "./Console.module.css";

const day = (secs: number) => new Date(secs * 1000).toISOString().slice(0, 10);

function Stamp({ row }: { row: AssetRow }) {
  switch (row.stamp.kind) {
    case "verified":
      return (
        <span className={s.stampOk}>
          <CheckIcon size={16} /> Verified, tier {row.stamp.tier}
        </span>
      );
    case "revoked":
      return (
        <span className={s.stampBad}>
          <BlockedIcon size={16} /> Revoked
        </span>
      );
    case "other":
      return <span>Not passing</span>;
    default:
      return <span className={s.muted}>None</span>;
  }
}

export function AssetTable({ rows, embed }: { rows: AssetRow[]; embed: boolean }) {
  return (
    <section className={s.assets} aria-labelledby="assets-title">
      <h2 id="assets-title" className={`display ${s.h2}`}>
        Assets on Solana
      </h2>
      <div className={s.tableWrap}>
        <table className={s.table}>
          <thead>
            <tr>
              <th scope="col">Asset</th>
              <th scope="col">ID</th>
              <th scope="col">Stamp</th>
              <th scope="col">Valid until</th>
              <th scope="col">Latest pack</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.assetId}>
                <th scope="row">{r.name ?? <span className={s.muted}>Uploaded asset</span>}</th>
                <td>
                  <code>{r.assetId}</code>
                </td>
                <td>
                  <Stamp row={r} />
                </td>
                <td className="tnum">{r.stamp.kind === "verified" || r.stamp.kind === "other" ? day(r.stamp.expiry) : "–"}</td>
                <td>
                  {r.latest ? (
                    <>
                      {r.latest.source} <span className={s.muted}>({r.latest.overall})</span>{" "}
                      <Link href={`/console?asset=${encodeURIComponent(r.assetId)}${embed ? "&embed=1" : ""}`}>View</Link>
                    </>
                  ) : (
                    <span className={s.muted}>Not inspected</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
