// A one-shot burst of sparkles radiating from the centre of its parent. Decorative only;
// hidden when reduced motion is requested (the parent's state carries the meaning).
import { SparkleIcon } from "./icons";
import s from "./Sparkles.module.css";

const COLORS = ["var(--mint)", "var(--text)", "#ffd166", "var(--bloom)"];

export function Sparkles({ count = 10, distance = 90, colors = COLORS }: { count?: number; distance?: number; colors?: string[] }) {
  return (
    <span className={s.burst} aria-hidden>
      {Array.from({ length: count }, (_, i) => {
        const angle = (360 / count) * i + (i % 2 ? 12 : 0);
        const d = distance * (i % 3 === 0 ? 1.15 : i % 3 === 1 ? 0.85 : 1);
        return (
          <span
            key={i}
            className={s.spark}
            style={
              {
                "--a": `${angle}deg`,
                "--d": `${d}px`,
                "--delay": `${(i % 4) * 25}ms`,
                color: colors[i % colors.length],
              } as React.CSSProperties
            }
          >
            <SparkleIcon size={i % 2 ? 12 : 18} />
          </span>
        );
      })}
    </span>
  );
}
