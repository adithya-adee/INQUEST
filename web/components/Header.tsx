// INQUEST's own chrome (Home, Console, Auditor, Demo view). The partner marketplace has its own
// header (components/market/MarketHeader.tsx) so the two apps are never confused.
import Link from "next/link";
import { webConfig } from "@/lib/server/config";
import { SparkleIcon } from "./icons";
import { ResetButton } from "./ResetButton";
import { Simulated } from "./Simulated";
import s from "./Header.module.css";

export type Space = "console" | "market" | "audit" | "demo";

const NAV: { space: Space; href: string; label: string }[] = [
  { space: "console", href: "/console", label: "Console" },
  { space: "market", href: "/market", label: "Marketplace" },
  { space: "audit", href: "/audit", label: "Auditor" },
];

export function Header({ current, embed = false }: { current?: Space; embed?: boolean }) {
  const simulated = webConfig().chain === "simulated";
  return (
    <header className={`${s.header} ${embed ? s.embed : ""}`}>
      <div className={s.inner}>
        <div className={s.left}>
          <Link href="/" className={s.brand} target={embed ? "_top" : undefined}>
            <SparkleIcon size={18} className={s.spark} />
            INQUEST
          </Link>
          {!embed && (
            <nav aria-label="INQUEST" className={s.nav}>
              {NAV.map((n) => (
                <Link key={n.space} href={n.href} className={s.navLink} aria-current={current === n.space ? "page" : undefined}>
                  {n.label}
                </Link>
              ))}
            </nav>
          )}
          {embed && current === "console" && <span className={s.by}>Console</span>}
        </div>
        <div className={s.right}>
          {simulated && <Simulated text="Simulated chain" short="Simulated" />}
          {!embed && <ResetButton />}
        </div>
      </div>
    </header>
  );
}
