// Tidemark's chrome. Tidemark is a demo marketplace built by a third party that integrates INQUEST:
// the cream partner bar says so on every marketplace page, and there is no INQUEST navigation or
// Reset demo here (a third-party app wouldn't have them).
import Link from "next/link";
import { webConfig } from "@/lib/server/config";
import { Simulated } from "../Simulated";
import s from "./MarketHeader.module.css";

export function MarketHeader({ embed = false }: { embed?: boolean }) {
  const simulated = webConfig().chain === "simulated";
  return (
    <>
      <div className={s.partner} role="note">
        <p className={s.partnerText}>
          <strong>Tidemark is a demo marketplace built by a third party.</strong>{" "}
          <span className={s.partnerMore}>It doesn&apos;t check documents itself: before every sale it asks INQUEST&apos;s Solana program.</span>
        </p>
        {!embed && (
          <Link href="/" className={s.back}>
            Back to INQUEST
          </Link>
        )}
      </div>
      <header className={`${s.header} ${embed ? s.embed : ""}`}>
        <div className={s.inner}>
          <Link href="/market" className={s.brand}>
            Tidemark
          </Link>
          <nav aria-label="Tidemark" className={s.nav}>
            <Link href="/market">Graded cards</Link>
            <Link href="/market/INQ-IN-2026-0001">Property</Link>
          </nav>
          {simulated && (
            <span className={s.sim}>
              <Simulated text="Simulated chain" short="Simulated" />
            </span>
          )}
        </div>
      </header>
    </>
  );
}
