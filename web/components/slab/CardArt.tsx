// Original card art, drawn in code. Cindermaw is an ember drake built from angular plates,
// with a holographic foil layer clipped to the plates. Pebblewhisk is a round, stone-furred
// creature with no foil. `foilAngle` (degrees) moves the foil sheen.
import { useId } from "react";

const PLATES = {
  wingBack: "118,98 62,30 84,74 54,62 98,108",
  wingFront: "140,96 156,14 168,46 196,34 178,74 160,100",
  tail: "96,112 58,124 22,152 44,152 72,136 110,130",
  body: "94,110 128,90 168,98 176,118 156,136 112,138",
  neck: "128,92 146,62 166,46 176,58 160,72 160,96",
  head: "162,44 186,38 206,48 192,58 172,60",
  jaw: "176,58 200,56 190,64",
  legBack: "112,134 104,156 122,156 128,136",
  legFront: "150,132 154,156 172,156 164,128",
  belly: "112,120 150,112 160,128 120,134",
  crest: "166,46 170,26 178,42 184,24 186,40",
};

export function CindermawArt({ foilAngle = 35 }: { foilAngle?: number }) {
  const id = useId().replace(/:/g, "");
  const rad = (foilAngle * Math.PI) / 180;
  const fx = 0.5 + Math.cos(rad) * 0.5;
  const fy = 0.5 + Math.sin(rad) * 0.5;
  return (
    <svg viewBox="0 0 240 168" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <linearGradient id={`${id}-foil`} x1={1 - fx} y1={1 - fy} x2={fx} y2={fy}>
          <stop offset="0" stopColor="#ff6b6b" />
          <stop offset="0.2" stopColor="#ffd166" />
          <stop offset="0.4" stopColor="#7ae582" />
          <stop offset="0.6" stopColor="#4cc9f0" />
          <stop offset="0.8" stopColor="#b388ff" />
          <stop offset="1" stopColor="#ff6b6b" />
        </linearGradient>
        <clipPath id={`${id}-plates`}>
          {Object.values(PLATES).map((p) => (
            <polygon key={p} points={p} />
          ))}
        </clipPath>
      </defs>
      <rect width="240" height="168" fill="#1c1013" />
      <polygon points="0,168 0,138 40,128 90,142 140,134 200,140 240,128 240,168" fill="#2a1719" />
      <polygon points="0,168 0,152 70,146 130,156 190,148 240,154 240,168" fill="#341c1d" />
      {[
        [30, 30, 1.4], [52, 18, 1], [212, 22, 1.2], [226, 72, 1], [20, 90, 1.1], [200, 108, 1.4], [90, 22, 0.9], [118, 54, 1],
      ].map(([x, y, r]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill="#f59e0b" opacity="0.7" />
      ))}
      {/* breath */}
      <polygon points="204,50 236,36 222,52 240,60 212,58" fill="#f97316" />
      <polygon points="206,52 228,46 218,54 230,58 210,56" fill="#fde68a" />
      {/* plates */}
      <polygon points={PLATES.wingBack} fill="#6b1d1d" />
      <polygon points="118,98 84,74 98,108" fill="#511616" />
      <polygon points={PLATES.tail} fill="#8a2420" />
      <polygon points={PLATES.legBack} fill="#5c1a18" />
      <polygon points={PLATES.body} fill="#b8321f" />
      <polygon points={PLATES.belly} fill="#e0702e" />
      <polygon points={PLATES.legFront} fill="#8f2a1c" />
      <polygon points={PLATES.neck} fill="#c7421f" />
      <polygon points={PLATES.crest} fill="#f59e0b" />
      <polygon points={PLATES.head} fill="#d9541f" />
      <polygon points={PLATES.jaw} fill="#7c2214" />
      <polygon points={PLATES.wingFront} fill="#9e2a1f" />
      <polygon points="156,14 160,100 140,96" fill="#7f2219" />
      <polygon points="168,46 178,74 160,100" fill="#b8321f" />
      <circle cx="184" cy="47" r="2.4" fill="#fde68a" />
      {/* foil, clipped to the plates */}
      <rect width="240" height="168" fill={`url(#${id}-foil)`} clipPath={`url(#${id}-plates)`} opacity="0.42" style={{ mixBlendMode: "screen" }} />
    </svg>
  );
}

export function PebblewhiskArt() {
  return (
    <svg viewBox="0 0 240 168" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <rect width="240" height="168" fill="#d9ddd4" />
      <polygon points="0,168 0,128 60,120 120,130 180,118 240,126 240,168" fill="#a9b39a" />
      <polygon points="0,168 0,146 80,140 160,150 240,142 240,168" fill="#8e9a7c" />
      {/* whisk tail */}
      <path d="M160 116 C190 108 200 84 186 70" fill="none" stroke="#6f766f" strokeWidth="7" strokeLinecap="round" />
      <ellipse cx="186" cy="66" rx="10" ry="8" fill="#5f7a43" />
      {/* body */}
      <ellipse cx="118" cy="104" rx="52" ry="40" fill="#8b9196" />
      <polygon points="76,96 92,78 104,92" fill="#9aa0a4" />
      <polygon points="104,76 122,66 132,82" fill="#a3a9ad" />
      <polygon points="136,80 154,78 160,98" fill="#7f8589" />
      <polygon points="82,118 98,108 104,128" fill="#7a8085" />
      <polygon points="140,112 160,106 154,128" fill="#9aa0a4" />
      {/* moss tufts */}
      <ellipse cx="104" cy="68" rx="14" ry="6" fill="#6b7f4a" />
      <ellipse cx="124" cy="64" rx="10" ry="5" fill="#7d9356" />
      {/* face */}
      <ellipse cx="110" cy="104" rx="22" ry="17" fill="#c9ccc8" />
      <circle cx="102" cy="100" r="3.2" fill="#2b2f33" />
      <circle cx="118" cy="100" r="3.2" fill="#2b2f33" />
      <ellipse cx="110" cy="109" rx="3" ry="2" fill="#5c5f63" />
      {/* ears */}
      <polygon points="88,82 82,64 98,76" fill="#7f8589" />
      <polygon points="130,78 140,62 140,82" fill="#7f8589" />
      {/* feet */}
      <ellipse cx="96" cy="142" rx="12" ry="5" fill="#6f766f" />
      <ellipse cx="136" cy="142" rx="12" ry="5" fill="#6f766f" />
    </svg>
  );
}
