import Link from "next/link";
import { webConfig } from "@/lib/server/config";
import { ChevronLeft } from "./icons";
import { ResetButton } from "./ResetButton";
import { Simulated } from "./Simulated";
import s from "./Header.module.css";

export function Header({ back }: { back?: { href: string; label: string } }) {
  const simulated = webConfig().chain === "simulated";
  return (
    <header className={s.header}>
      <div className={s.inner}>
        <div className={s.left}>
          <Link href="/" className={s.brand}>
            Tidemark
          </Link>
          <span className={s.by}>Checked by INQUEST</span>
          {back && (
            <Link href={back.href} className={s.back} aria-label={back.label}>
              <ChevronLeft />
              <span className={s.backLabel}>{back.label}</span>
            </Link>
          )}
        </div>
        <div className={s.right}>
          {simulated && <Simulated text="Simulated chain" short="Simulated" />}
          <ResetButton />
        </div>
      </div>
    </header>
  );
}
