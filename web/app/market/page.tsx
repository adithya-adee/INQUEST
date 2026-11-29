// Tidemark's listings (a partner demo app). Each badge is read from Solana: Tidemark shows
// INQUEST's stamp, it never checks documents itself.
import Link from "next/link";
import { TiltSlab } from "@/components/collection/TiltSlab";
import { BlockedIcon, CheckIcon } from "@/components/icons";
import { MarketHeader } from "@/components/market/MarketHeader";
import { Simulated } from "@/components/Simulated";
import type { SealState } from "@/components/slab/Slab";
import { CARDS } from "@/lib/shared/cards";
import { money } from "@/lib/shared/format";
import { PLOT } from "@/lib/shared/property";
import { chain } from "@/lib/server/chain";
import { webConfig } from "@/lib/server/config";
import { store } from "@/lib/server/state";
import s from "./market.module.css";

export const dynamic = "force-dynamic";

const ORDER = ["INQ-CL-2026-0001", "INQ-CL-2026-0002"];

export default async function MarketPage({ searchParams }: { searchParams: Promise<{ embed?: string }> }) {
  const embed = (await searchParams).embed === "1";
  const adapter = chain();
  const simulated = adapter.mode === "simulated";
  // The stamp comes from the chain; the record only tells "revoked" from "never published".
  const recorded = await store(webConfig()).list().catch(() => new Map<string, never>());
  const cards = await Promise.all(
    ORDER.map(async (id) => {
      const card = CARDS[id];
      if (!card) throw new Error(`no card face for ${id}`);
      const att = await adapter.getAttestation(id).catch(() => null);
      const verified = att?.overall === "PASS";
      const revoked = !verified && recorded.get(id)?.published?.action === "revoke";
      const seal: SealState = verified ? { kind: "verified", tier: att.tier, network: adapter.network } : revoked ? { kind: "revoked" } : { kind: "none" };
      return { card, att: verified ? att : null, revoked, seal };
    }),
  );
  const q = embed ? "?embed=1" : "";

  return (
    <>
      <MarketHeader embed={embed} />
      <main className={s.page}>
        <div className={s.intro}>
          <h1 className={`display ${s.title}`}>Graded cards</h1>
          <p className={s.lede}>Shares of graded cards held in the vault. A share can be bought only while INQUEST&apos;s stamp is on Solana.</p>
        </div>

        <div className={s.case}>
          <div className={s.row}>
            {cards.map(({ card, seal }, i) => (
              <Link
                key={card.assetId}
                href={`/market/${card.assetId}${q}`}
                className={`${s.slabLink} ${i === 0 ? s.fanLeft : s.fanRight}`}
                tabIndex={-1}
                aria-hidden
              >
                <TiltSlab card={card} seal={seal} interactive={card.art === "cindermaw"} />
              </Link>
            ))}
          </div>
        </div>

        <div className={s.row}>
          {cards.map(({ card, att, revoked }, i) => (
            <section key={card.assetId} className={s.listing} aria-labelledby={`t-${card.assetId}`}>
              <h2 id={`t-${card.assetId}`} className={`display ${s.name}`}>
                {card.name}
                {card.variant ? `, ${card.variant.toLowerCase()}` : ""}
              </h2>
              <p className={s.line}>
                {card.set}, card {card.number}
              </p>
              <p className={s.line}>
                Grade {card.grade} {card.gradeWord}
              </p>
              <p className={`${s.price} num`}>
                {card.forSale ? `${card.shares} shares at ${money(card.pricePerShareMinor, card.currency)} each` : "Not for sale"}
              </p>
              <p className={`${s.status} ${att ? s.verified : ""}`}>
                {att ? (
                  <>
                    <CheckIcon size={18} className={s.ok} />
                    <span className={s.okText}>Verified by INQUEST, tier {att.tier}</span>
                    {simulated && <Simulated />}
                  </>
                ) : revoked ? (
                  <>
                    <BlockedIcon size={18} className={s.bad} />
                    <span className={s.badText}>Verification revoked</span>
                  </>
                ) : (
                  <span className={s.muted}>Not verified by INQUEST</span>
                )}
              </p>
              <Link href={`/market/${card.assetId}${q}`} className={`btn ${i === 0 ? "btnMint" : ""}`}>
                View listing
              </Link>
            </section>
          ))}
        </div>

        <p className={s.also}>
          Also on Tidemark: <Link href={`/market/${PLOT.assetId}${q}`}>a property in {PLOT.place}</Link>
        </p>
      </main>
    </>
  );
}
