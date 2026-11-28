import Link from "next/link";
import { Header } from "@/components/Header";

// Placeholder until the collection screen (Phase 4, step 4).
export default function Page() {
  return (
    <>
      <Header />
      <main style={{ padding: "32px var(--side)" }}>
        <Link href="/card/INQ-CL-2026-0001">Cindermaw</Link>
      </main>
    </>
  );
}
