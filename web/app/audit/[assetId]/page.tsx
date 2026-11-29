// Auditor: check any record of an asset's latest pack against the root stamped on Solana, and
// replay the whole verification from the documents.
import Link from "next/link";
import { isValidAssetId } from "@inquest/publisher";
import { notFound } from "next/navigation";
import { AuditScreen, type RecordGroup } from "@/components/audit/AuditScreen";
import { Header } from "@/components/Header";
import { assetById } from "@/lib/shared/catalog";
import { checkCopy } from "@/lib/shared/checks";
import { chain } from "@/lib/server/chain";
import { webConfig } from "@/lib/server/config";
import { store } from "@/lib/server/state";
import s from "../audit.module.css";

export const dynamic = "force-dynamic";

const NAV_INPUTS = [
  ["N:appraised_value_minor", "Appraised value"],
  ["N:liabilities_minor", "Liabilities"],
  ["N:units", "Share count"],
] as const;

export default async function AuditPage({ params }: { params: Promise<{ assetId: string }> }) {
  const { assetId: raw } = await params;
  const assetId = decodeURIComponent(raw);
  if (!isValidAssetId(assetId)) notFound();
  const name = assetById(assetId)?.name ?? assetId;
  const current = await store(webConfig()).current(assetId);

  if (!current) {
    return (
      <>
        <Header current="audit" />
        <main className={s.empty}>
          <h1 className={`display ${s.title}`}>Evidence behind {name}</h1>
          <p>
            No pack for this asset has been inspected yet. <Link href="/console">Inspect one in the Console</Link>, then come back to check its evidence.
          </p>
        </main>
      </>
    );
  }

  const adapter = chain();
  const att = await adapter.getAttestation(assetId).catch(() => null);
  const files = [...current.files.keys()].filter((f) => f !== "manifest.json").sort();
  const groups: RecordGroup[] = [
    { label: "Checks", records: current.report.checks.map((c) => ({ id: `C:${c.id}`, label: `${c.id} ${checkCopy(c.name, c.id).label}` })) },
    ...(files.length ? [{ label: "Documents", records: files.map((f) => ({ id: `F:${f}`, label: f })) }] : []),
    { label: "NAV inputs", records: NAV_INPUTS.map(([id, label]) => ({ id, label })) },
  ];

  return (
    <>
      <Header current="audit" />
      <main>
        <AuditScreen
          assetId={assetId}
          name={name}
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
