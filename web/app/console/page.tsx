// INQUEST Console (issuers): upload or pick a pack, inspect it, publish the result to Solana.
import { isValidAssetId } from "@inquest/publisher";
import { ConsoleScreen, type Inspected } from "@/components/console/ConsoleScreen";
import { Header } from "@/components/Header";
import { assetRows } from "@/lib/server/assets";
import { chain } from "@/lib/server/chain";
import { explorerQuery, serverEnv, webConfig } from "@/lib/server/config";
import { documentsOf } from "@/lib/server/intake";
import { listSamples } from "@/lib/server/samples";
import { store } from "@/lib/server/state";
import { uploadLimitBytes } from "@/lib/shared/upload";

export const dynamic = "force-dynamic";

export default async function ConsolePage({ searchParams }: { searchParams: Promise<{ asset?: string; embed?: string }> }) {
  const q = await searchParams;
  const embed = q.embed === "1";
  const env = serverEnv();
  const cfg = webConfig(env);
  const adapter = chain();
  const st = store(cfg);
  const [samples, rows, current] = await Promise.all([
    listSamples(cfg),
    st.list().then((recorded) => assetRows(adapter, recorded)),
    q.asset && isValidAssetId(q.asset) ? st.current(q.asset) : null,
  ]);
  const initial: Inspected | null = current
    ? {
        packId: current.packId,
        assetId: current.report.asset_id,
        known: rows.some((r) => r.assetId === current.report.asset_id && r.name !== null),
        report: current.report,
        runMs: null,
        source: current.source,
        documents: documentsOf(current.files),
      }
    : null;
  return (
    <>
      <Header current="console" embed={embed} />
      <main>
        <ConsoleScreen
          samples={samples.map((x) => ({ file: x.file, group: x.asset.name, label: x.label, note: x.note }))}
          initialRows={rows}
          initial={initial}
          mode={adapter.mode}
          network={adapter.network}
          explorer={explorerQuery()}
          enclave={cfg.publish === "enclave"}
          embed={embed}
          maxUploadBytes={uploadLimitBytes(env)}
        />
      </main>
    </>
  );
}
