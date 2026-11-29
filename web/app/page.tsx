// Home: what INQUEST is, in one sentence, and a door into each space with who it's for.
import Link from "next/link";
import { Header } from "@/components/Header";
import { AuditGlyph, PackGlyph, StallGlyph } from "@/components/home/Glyphs";
import { Slab } from "@/components/slab/Slab";
import { CARDS } from "@/lib/shared/cards";
import { chain } from "@/lib/server/chain";
import s from "./home.module.css";

export const dynamic = "force-dynamic";

export default function Home() {
  const network = chain().network;
  const card = CARDS["INQ-CL-2026-0001"]!;
  return (
    <>
      <Header />
      <main className={s.page}>
        <h1 className={`display ${s.sentence}`}>
          INQUEST checks the evidence behind a real-world asset and stamps the result on Solana, so any app can refuse assets that
          aren&apos;t verified.
        </h1>

        <div className={s.doors}>
          <section className={s.door} aria-labelledby="door-console">
            <span className={s.glyph}>
              <PackGlyph />
            </span>
            <p className={s.who}>For issuers</p>
            <h2 id="door-console" className={s.name}>
              INQUEST Console
            </h2>
            <p className={s.what}>Upload an asset&apos;s evidence pack, read the report, and publish the stamp to Solana.</p>
            <Link href="/console" className={`btn btnMint ${s.go}`}>
              Open the Console
            </Link>
          </section>

          <section className={s.door} aria-labelledby="door-market">
            <span className={s.glyph}>
              <StallGlyph />
            </span>
            <p className={s.who}>For apps</p>
            <h2 id="door-market" className={s.name}>
              Partner marketplace
            </h2>
            <p className={s.what}>
              See an app that calls <code>require_verified</code> before every sale. Tidemark is a demo app built by a third party.
            </p>
            <Link href="/market" className={s.textGo}>
              Open Tidemark
            </Link>
          </section>

          <section className={s.door} aria-labelledby="door-audit">
            <span className={s.glyph}>
              <AuditGlyph />
            </span>
            <p className={s.who}>For auditors</p>
            <h2 id="door-audit" className={s.name}>
              Auditor
            </h2>
            <p className={s.what}>Check any record against the stamp on Solana and replay the whole verification from the documents.</p>
            <Link href="/audit" className={s.textGo}>
              Open the Auditor
            </Link>
          </section>
        </div>

        <div className={s.foot}>
          <div className={s.miniSlab} aria-hidden>
            <Slab card={card} seal={{ kind: "verified", tier: 3, network, fresh: true }} scan={{ band: null, bands: 7, failed: false }} mismatch={null} />
          </div>
          <p className={s.note}>
            A stamp lasts 90 days from the evidence date. Apps check it on every purchase, and a failed pack revokes it at once.{" "}
            <Link href="/demo">Demo view: issuer and partner app side by side</Link>
          </p>
        </div>
      </main>
    </>
  );
}
