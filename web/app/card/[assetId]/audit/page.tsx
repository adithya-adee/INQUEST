import { readFile } from "node:fs/promises";
import { join } from "node:path";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AuditScreen, type RecordGroup } from "@/components/audit/AuditScreen";
import { Header } from "@/components/Header";
import { CARDS } from "@/lib/shared/cards";
import { assetById } from "@/lib/shared/catalog";
import { checkCopy } from "@/lib/shared/checks";
import { chain } from "@/lib/server/chain";
import { webConfig } from "@/lib/server/config";
import { packDirPath } from "@/lib/server/evidence";
import { packs } from "@/lib/server/state";
import s from "./audit.module.css";

export const dynamic = "force-dynamic";

const NAV_INPUTS = [
  ["N:appraised_value_minor", "Appraised value"],
  ["N:liabilities_minor", "Liabilities"],
  ["N:units", "Share count"],
] as const;

export default async function AuditPage({ params }: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await params;
  const asset = assetById(assetId);
  const card = CARDS[assetId];
  if (!asset || !card) notFound();
  const back = { href: `/card/${assetId}`, label: card.name };
  const current = packs().get(assetId);

  if (!current) {
    return (
      <>
        <Header back={back} />
        <main className={s.empty}>
          <h1 className={`display ${s.title}`}>Evidence behind {card.name}</h1>
          <p>
            Nothing has been inspected yet. <Link href={back.href}>Inspect the card</Link>, then come back to check its evidence.
          </p>
        </main>
      </>
    );
  }

  const adapter = chain();
  const att = await adapter.getAttestation(assetId).catch(() => null);
  const files: string[] = [];
  if (current.dir) {
    const manifest = JSON.parse(await readFile(join(packDirPath(webConfig(), current.dir), "manifest.json"), "utf8")) as {
      files: { name: string }[];
    };
    files.push(...manifest.files.map((f) => f.name));
  }
  const groups: RecordGroup[] = [
    { label: "Checks", records: current.report.checks.map((c) => ({ id: `C:${c.id}`, label: `${c.id} ${checkCopy(c.name, c.id).label}` })) },
    ...(files.length ? [{ label: "Documents", records: files.map((f) => ({ id: `F:${f}`, label: f })) }] : []),
    { label: "NAV inputs", records: NAV_INPUTS.map(([id, label]) => ({ id, label })) },
  ];

  return (
    <>
      <Header back={back} />
      <main>
        <AuditScreen
          assetId={assetId}
          name={card.name}
          packId={current.packId}
          groups={groups}
          reportRoot={current.report.evidence_root}
          onChainRoot={att?.overall === "PASS" ? att.evidenceRoot : null}
          mode={adapter.mode}
        />
      </main>
    </>
  );
}
