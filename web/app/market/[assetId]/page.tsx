import { notFound } from "next/navigation";
import { ListingScreen } from "@/components/market/ListingScreen";
import { MarketHeader } from "@/components/market/MarketHeader";
import { CARDS } from "@/lib/shared/cards";
import { PLOT } from "@/lib/shared/property";
import { chain } from "@/lib/server/chain";
import { explorerQuery, webConfig } from "@/lib/server/config";
import { store } from "@/lib/server/state";

export const dynamic = "force-dynamic";

export default async function ListingPage({
  params,
  searchParams,
}: {
  params: Promise<{ assetId: string }>;
  searchParams: Promise<{ embed?: string }>;
}) {
  const { assetId } = await params;
  const embed = (await searchParams).embed === "1";
  const card = CARDS[assetId];
  const plot = assetId === PLOT.assetId ? PLOT : null;
  if (!card && !plot) notFound();
  const adapter = chain();
  const [attestation, recorded] = await Promise.all([
    adapter.getAttestation(assetId).catch(() => null),
    store(webConfig()).get(assetId).catch(() => null),
  ]);
  const revoked = attestation?.overall !== "PASS" && recorded?.published?.action === "revoke";
  return (
    <>
      <MarketHeader embed={embed} />
      <main>
        <ListingScreen
          assetId={assetId}
          subject={card ? { kind: "card", card } : { kind: "plot", plot: plot! }}
          mode={adapter.mode}
          network={adapter.network}
          initialAttestation={attestation}
          initialRevoked={revoked}
          explorer={explorerQuery()}
          forSale={card ? card.forSale : true}
        />
      </main>
    </>
  );
}
