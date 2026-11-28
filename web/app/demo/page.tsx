// Demo view (video aid): the issuer's Console and the partner marketplace side by side, as two
// real pages in iframes. They share this server (and its chain); the marketplace's badge updates
// the moment the Console publishes.
import Link from "next/link";
import { ResetButton } from "@/components/ResetButton";
import { SparkleIcon } from "@/components/icons";
import { Simulated } from "@/components/Simulated";
import { webConfig } from "@/lib/server/config";
import s from "./demo.module.css";

export const dynamic = "force-dynamic";

export default async function DemoView({ searchParams }: { searchParams: Promise<{ asset?: string }> }) {
  const asset = (await searchParams).asset ?? "INQ-CL-2026-0001";
  const simulated = webConfig().chain === "simulated";
  const id = encodeURIComponent(asset);
  return (
    <div className={s.page}>
      <header className={s.head}>
        <p className={s.lede}>
          <Link href="/" className={s.brand}>
            <SparkleIcon size={16} className={s.spark} />
            INQUEST
          </Link>
          <span>Demo view: the issuer&apos;s Console and a partner app, side by side.</span>
        </p>
        <div className={s.right}>
          {simulated && <Simulated text="Simulated chain" short="Simulated" />}
          <ResetButton />
        </div>
      </header>
      <div className={s.panes}>
        <section className={s.pane} aria-label="Issuer: INQUEST Console">
          <h2 className={s.caption}>
            <span className={s.who}>Issuer</span> INQUEST Console
          </h2>
          <iframe className={s.frame} src={`/console?embed=1&asset=${id}`} title="INQUEST Console" />
        </section>
        <section className={s.pane} aria-label="Partner app: Tidemark">
          <h2 className={s.caption}>
            <span className={s.who}>Partner app</span> Tidemark marketplace
          </h2>
          <iframe className={s.frame} src={`/market/${id}?embed=1`} title="Tidemark marketplace" />
        </section>
      </div>
    </div>
  );
}
