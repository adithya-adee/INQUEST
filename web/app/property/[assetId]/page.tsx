import { notFound } from "next/navigation";
import { CardScreen } from "@/components/card/CardScreen";
import { Header } from "@/components/Header";
import { assetById } from "@/lib/shared/catalog";
import { PLOT } from "@/lib/shared/property";
import { chain } from "@/lib/server/chain";
import { explorerQuery } from "@/lib/server/config";

export const dynamic = "force-dynamic";

// The same verification column and choreography as the card screen, with a survey sheet in
// place of the slab: the checks are general, only the documents differ.
export default async function PropertyPage({ params }: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await params;
  const asset = assetById(assetId);
  if (!asset || asset.kind !== "property" || assetId !== PLOT.assetId) notFound();
  const adapter = chain();
  const attestation = await adapter.getAttestation(assetId).catch(() => null);
  return (
    <>
      <Header back={{ href: "/", label: "Collection" }} />
      <main>
        <CardScreen
          asset={asset}
          subject={{ kind: "plot", plot: PLOT }}
          mode={adapter.mode}
          network={adapter.network}
          initialAttestation={attestation}
          explorer={explorerQuery()}
        />
      </main>
    </>
  );
}
