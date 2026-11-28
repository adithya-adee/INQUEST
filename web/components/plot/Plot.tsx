// The property's stand-in for the slab: a survey sheet with the plot outlined. Quieter than the
// slab; the same seal, revoked mark and scan line land on it.
import type { PlotFace } from "@/lib/shared/property";
import { RevokedMark, VerifiedSeal } from "../slab/Seal";
import { Sparkles } from "../Sparkles";
import type { ScanState, SealState } from "../slab/Slab";
import s from "./Plot.module.css";

export function Plot({ plot, seal, scan }: { plot: PlotFace; seal: SealState; scan: ScanState }) {
  return (
    <figure className={s.root} aria-label={`Survey sheet for ${plot.survey}, ${plot.place}`}>
      <div className={s.sheet}>
        <div className={s.head}>
          <p className={s.kicker}>Survey sheet, {plot.place}</p>
          <p className={s.survey}>{plot.survey}</p>
        </div>
        <svg viewBox="0 0 300 300" className={s.map} aria-hidden>
          <defs>
            <pattern id="plot-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="8" stroke="#0b6b4c" strokeWidth="1.4" opacity="0.45" />
            </pattern>
          </defs>
          {/* neighbours */}
          <polygon points="20,40 120,30 110,120 15,128" fill="none" stroke="#b07acb" strokeDasharray="4 4" />
          <polygon points="210,48 290,56 284,150 196,140" fill="none" stroke="#b07acb" strokeDasharray="4 4" />
          <text x="52" y="84" className={s.neighbour}>112/4A</text>
          <text x="226" y="104" className={s.neighbour}>112/5</text>
          {/* road */}
          <rect x="0" y="252" width="300" height="34" fill="#efe4f7" />
          <text x="150" y="274" textAnchor="middle" className={s.road}>Road</text>
          {/* the plot */}
          <polygon points="118,56 204,62 214,226 84,236 96,130" fill="url(#plot-hatch)" stroke="#1f0d26" strokeWidth="2.5" strokeLinejoin="round" />
          {[
            ["A", 118, 50],
            ["B", 208, 56],
            ["C", 220, 238],
            ["D", 76, 248],
            ["E", 86, 128],
          ].map(([l, x, y]) => (
            <text key={l as string} x={x as number} y={y as number} className={s.corner}>
              {l}
            </text>
          ))}
          <text x="152" y="150" textAnchor="middle" className={s.label}>{plot.survey.split("/").slice(1).join("/")}</text>
          {/* north arrow */}
          <g transform="translate(270 22)">
            <path d="M0 18 L6 0 L12 18 L6 13 Z" fill="#1f0d26" />
            <text x="6" y="32" textAnchor="middle" className={s.north}>N</text>
          </g>
        </svg>
        <p className={s.owner}>Owner of record: {plot.owner}</p>
      </div>

      {scan.band !== null && (
        <span
          className={`${s.scan} ${scan.failed ? s.scanFailed : ""}`}
          style={{ top: `${((scan.band + 0.5) / scan.bands) * 100}%` }}
          aria-hidden
        />
      )}

      <div className={s.sealSpot} aria-live="polite">
        {seal.kind === "verified" && (
          <div key="v" className={seal.fresh ? s.sealIn : s.sealStill}>
            <VerifiedSeal tier={seal.tier} simulated={seal.simulated} />
            {seal.fresh && <Sparkles count={12} />}
          </div>
        )}
        {seal.kind === "lifting" && (
          <div key="l" className={s.sealOut}>
            <VerifiedSeal tier={seal.tier} simulated={seal.simulated} />
          </div>
        )}
        {seal.kind === "revoked" && (
          <div key="r" className={s.revokedIn}>
            <RevokedMark />
          </div>
        )}
      </div>
    </figure>
  );
}
