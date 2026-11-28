import { notFound } from "next/navigation";
import { CardScreen } from "@/components/card/CardScreen";
import { Header } from "@/components/Header";
import { CARDS } from "@/lib/shared/cards";
import { assetById } from "@/lib/shared/catalog";
import { chain } from "@/lib/server/chain";
import { explorerQuery } from "@/lib/server/config";

export const dynamic = "force-dynamic";

export default async function CardPage({ params }: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await params;
  const asset = assetById(assetId);
  const card = CARDS[assetId];
  if (!asset || !card) notFound();
  const adapter = chain();
  const attestation = await adapter.getAttestation(assetId).catch(() => null);
  return (
    <>
      <Header back={{ href: "/", label: "All cards" }} />
      <main>
        <CardScreen asset={asset} subject={{ kind: "card", card }} mode={adapter.mode} network={adapter.network} initialAttestation={attestation} explorer={explorerQuery()} />
      </main>
    </>
  );
}
