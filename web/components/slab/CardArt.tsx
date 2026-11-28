// Original card art, drawn in code. Cindermaw is an ember drake built from jewel-toned plates
// (ruby body, sapphire and emerald wings, amethyst back wing, topaz belly, gold crest)
// under a jamun night sky, with a holographic foil layer clipped to the plates. Pebblewhisk is a
// round, stone-furred creature in pastel moss and slate, with no foil. `foilAngle` (degrees)
// moves the foil sheen; `foilStrength` (0..1) sets how strongly it shows.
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

const STARS: readonly [number, number, number][] = [
  [22, 18, 1.3], [48, 34, 0.8], [88, 14, 1.1], [214, 20, 1.4], [230, 64, 0.9], [16, 76, 1], [62, 58, 0.7], [196, 96, 0.8], [120, 24, 0.9],
];

export function CindermawArt({ foilAngle = 35, foilStrength = 0.28 }: { foilAngle?: number; foilStrength?: number }) {
  const id = useId().replace(/:/g, "");
  const rad = (foilAngle * Math.PI) / 180;
  const fx = 0.5 + Math.cos(rad) * 0.5;
  const fy = 0.5 + Math.sin(rad) * 0.5;
  return (
    <svg viewBox="0 0 240 168" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <radialGradient id={`${id}-sky`} cx="0.68" cy="0.42" r="0.75">
          <stop offset="0" stopColor="#7a2a5e" />
          <stop offset="0.45" stopColor="#3d1146" />
          <stop offset="1" stopColor="#1a0820" />
        </radialGradient>
        <linearGradient id={`${id}-foil`} x1={1 - fx} y1={1 - fy} x2={fx} y2={fy}>
          <stop offset="0" stopColor="#ff6bd6" />
          <stop offset="0.18" stopColor="#ffd166" />
          <stop offset="0.36" stopColor="#9ff2cf" />
          <stop offset="0.54" stopColor="#6ec8ff" />
          <stop offset="0.72" stopColor="#c58cff" />
          <stop offset="0.9" stopColor="#ff6bd6" />
        </linearGradient>
        <clipPath id={`${id}-plates`}>
          {Object.values(PLATES).map((p) => (
            <polygon key={p} points={p} />
          ))}
        </clipPath>
      </defs>
      <rect width="240" height="168" fill={`url(#${id}-sky)`} />
      {STARS.map(([x, y, r]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill="#fbf4ff" opacity="0.85" />
      ))}
      <circle cx="212" cy="30" r="9" fill="#ffe7b3" opacity="0.9" />
      <circle cx="216" cy="27" r="8" fill="#3d1146" />
      {/* lava ground */}
      <polygon points="0,168 0,138 40,128 90,142 140,134 200,140 240,128 240,168" fill="#3a0f2e" />
      <polygon points="0,168 0,152 70,146 130,156 190,148 240,154 240,168" fill="#5a1530" />
      <path d="M20 160 Q60 150 96 158 T170 154 T236 160" fill="none" stroke="#ff8a3d" strokeWidth="2" opacity="0.8" />
      {/* breath */}
      <polygon points="204,50 236,36 222,52 240,60 212,58" fill="#ff8a3d" />
      <polygon points="206,52 228,46 218,54 230,58 210,56" fill="#ffe08a" />
      {/* plates */}
      <polygon points={PLATES.wingBack} fill="#6a3fc4" />
      <polygon points="118,98 84,74 98,108" fill="#4a2a9a" />
      <polygon points={PLATES.tail} fill="#b3123f" />
      <polygon points={PLATES.legBack} fill="#7e0f33" />
      <polygon points={PLATES.body} fill="#d7193f" />
      <polygon points={PLATES.belly} fill="#ffb627" />
      <polygon points={PLATES.legFront} fill="#a3123a" />
      <polygon points={PLATES.neck} fill="#e8364f" />
      <polygon points={PLATES.crest} fill="#ffd23f" />
      <polygon points={PLATES.head} fill="#ff5a3c" />
      <polygon points={PLATES.jaw} fill="#8c0d2e" />
      <polygon points={PLATES.wingFront} fill="#1f6fd9" />
      <polygon points="156,14 160,100 140,96" fill="#1550a8" />
      <polygon points="168,46 178,74 160,100" fill="#13a37f" />
      <circle cx="184" cy="47" r="2.6" fill="#9ff2cf" />
      <circle cx="184.8" cy="46.2" r="0.9" fill="#fbf4ff" />
      {/* foil, clipped to the plates */}
      <rect
        width="240"
        height="168"
        fill={`url(#${id}-foil)`}
        clipPath={`url(#${id}-plates)`}
        opacity={foilStrength}
        style={{ mixBlendMode: "screen" }}
      />
    </svg>
  );
}

export function PebblewhiskArt() {
  return (
    <svg viewBox="0 0 240 168" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <rect width="240" height="168" fill="#e6d7f5" />
      <circle cx="44" cy="34" r="16" fill="#fff4c9" />
      <path d="M150 30 l3 7 7 3 -7 3 -3 7 -3 -7 -7 -3 7 -3z" fill="#fbf4ff" />
      <path d="M196 54 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2z" fill="#fbf4ff" />
      <polygon points="0,168 0,124 50,112 110,124 170,108 240,120 240,168" fill="#b9a2d8" />
      <polygon points="0,168 0,142 80,134 160,146 240,136 240,168" fill="#8fd9b4" />
      {/* mushroom */}
      <rect x="196" y="128" width="6" height="12" rx="2" fill="#fbf4ff" />
      <ellipse cx="199" cy="128" rx="11" ry="7" fill="#ff8fa3" />
      <circle cx="195" cy="126" r="1.6" fill="#fbf4ff" />
      <circle cx="202" cy="125" r="1.3" fill="#fbf4ff" />
      {/* whisk tail */}
      <path d="M160 116 C190 108 200 84 186 70" fill="none" stroke="#6f7fa8" strokeWidth="7" strokeLinecap="round" />
      <ellipse cx="186" cy="66" rx="11" ry="9" fill="#5fcf98" />
      <ellipse cx="183" cy="63" rx="4" ry="2.5" fill="#9ff2cf" />
      {/* body */}
      <ellipse cx="118" cy="104" rx="52" ry="40" fill="#8796c4" />
      <polygon points="76,96 92,78 104,92" fill="#9eacd6" />
      <polygon points="104,76 122,66 132,82" fill="#aab7de" />
      <polygon points="136,80 154,78 160,98" fill="#7684b5" />
      <polygon points="82,118 98,108 104,128" fill="#7381b0" />
      <polygon points="140,112 160,106 154,128" fill="#9eacd6" />
      {/* moss tufts */}
      <ellipse cx="104" cy="68" rx="15" ry="6.5" fill="#5fcf98" />
      <ellipse cx="124" cy="64" rx="11" ry="5.5" fill="#8ee6b9" />
      <circle cx="112" cy="62" r="2.5" fill="#ff8fa3" />
      {/* face */}
      <ellipse cx="110" cy="104" rx="23" ry="18" fill="#efe9fb" />
      <ellipse cx="96" cy="108" rx="5" ry="3" fill="#ffb0c0" />
      <ellipse cx="124" cy="108" rx="5" ry="3" fill="#ffb0c0" />
      <circle cx="102" cy="100" r="3.6" fill="#2b1838" />
      <circle cx="118" cy="100" r="3.6" fill="#2b1838" />
      <circle cx="103.2" cy="98.8" r="1.2" fill="#fbf4ff" />
      <circle cx="119.2" cy="98.8" r="1.2" fill="#fbf4ff" />
      <path d="M106 109 q4 3 8 0" fill="none" stroke="#5c4a6e" strokeWidth="1.6" strokeLinecap="round" />
      {/* ears */}
      <polygon points="88,82 82,64 98,76" fill="#7684b5" />
      <polygon points="130,78 140,62 140,82" fill="#7684b5" />
      {/* feet */}
      <ellipse cx="96" cy="142" rx="12" ry="5" fill="#6f7fa8" />
      <ellipse cx="136" cy="142" rx="12" ry="5" fill="#6f7fa8" />
    </svg>
  );
}
