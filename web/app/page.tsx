import Link from "next/link";
import { TiltSlab } from "@/components/collection/TiltSlab";
import { Header } from "@/components/Header";
import { CheckIcon } from "@/components/icons";
import { Simulated } from "@/components/Simulated";
import type { SealState } from "@/components/slab/Slab";
import { CARDS } from "@/lib/shared/cards";
import { money } from "@/lib/shared/format";
import { PLOT } from "@/lib/shared/property";
import { chain } from "@/lib/server/chain";
import s from "./collection.module.css";

export const dynamic = "force-dynamic";

const ORDER = ["INQ-CL-2026-0001", "INQ-CL-2026-0002"];

export default async function CollectionPage() {
  const adapter = chain();
  const simulated = adapter.mode === "simulated";
  const cards = await Promise.all(
    ORDER.map(async (id) => {
      const card = CARDS[id];
      if (!card) throw new Error(`no card face for ${id}`);
      const att = await adapter.getAttestation(id).catch(() => null);
      const seal: SealState = att?.overall === "PASS" ? { kind: "verified", tier: att.tier, network: adapter.network } : { kind: "none" };
      return { card, att, seal };
    }),
  );

  return (
    <>
      <Header />
      <main className={s.page}>
        <div className={s.intro}>
          <h1 className={`display ${s.title}`}>Graded cards</h1>
          <p className={s.lede}>A share can be bought only while Solana holds a passing attestation for the card.</p>
        </div>

        <div className={s.case}>
          <div className={s.row}>
            {cards.map(({ card, seal }, i) => (
              <Link
                key={card.assetId}
                href={`/card/${card.assetId}`}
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
          {cards.map(({ card, att }) => (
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
                {card.forSale
                  ? `${card.shares} shares at ${money(card.pricePerShareMinor, card.currency)} each`
                  : "Not for sale"}
              </p>
              <p className={`${s.status} ${att?.overall === "PASS" ? s.verified : ""}`}>
                {att?.overall === "PASS" ? (
                  <>
                    <CheckIcon size={18} className={s.ok} />
                    <span className={s.okText}>Verified on Solana, tier {att.tier}</span>
                    {simulated && <Simulated />}
                  </>
                ) : (
                  <span className={s.muted}>Not inspected yet</span>
                )}
              </p>
              {card.forSale ? (
                <Link href={`/card/${card.assetId}`} className="btn btnMint">
                  Inspect card
                </Link>
              ) : (
                <Link href={`/card/${card.assetId}`} className="btn">
                  View card
                </Link>
              )}
            </section>
          ))}
        </div>

        <p className={s.also}>
          The same checks work for property.{" "}
          <Link href={`/property/${PLOT.assetId}`}>View the plot in {PLOT.place}</Link>
        </p>
      </main>
    </>
  );
}
