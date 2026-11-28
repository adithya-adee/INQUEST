"use client";

// The collection's one motion moment: Cindermaw's foil follows the pointer, and the slab tilts
// a little toward it. It responds to the pointer and nothing else; with reduced motion the
// foil stays at a fixed angle and nothing moves.
import { useRef, useState } from "react";
import type { CardFace } from "@/lib/shared/cards";
import { Slab, type SealState } from "../slab/Slab";
import s from "./TiltSlab.module.css";

const IDLE = { angle: 35, rx: 0, ry: 0 };
const NO_SCAN = { band: null, bands: 7, failed: false };

export function TiltSlab({ card, seal, interactive }: { card: CardFace; seal: SealState; interactive: boolean }) {
  const [t, setT] = useState(IDLE);
  const ref = useRef<HTMLDivElement>(null);

  const move = (e: React.PointerEvent) => {
    if (!interactive || !ref.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const r = ref.current.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    setT({ angle: (Math.atan2(y, x) * 180) / Math.PI + 180, rx: -y * 8, ry: x * 10 });
  };

  return (
    <div ref={ref} className={s.tilt} onPointerMove={move} onPointerLeave={() => setT(IDLE)}>
      <div className={s.inner} style={{ transform: `perspective(900px) rotateX(${t.rx}deg) rotateY(${t.ry}deg)` }}>
        <Slab card={card} seal={seal} scan={NO_SCAN} mismatch={null} foilAngle={t.angle} />
      </div>
    </div>
  );
}
