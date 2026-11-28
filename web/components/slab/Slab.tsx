// The graded-card slab: acrylic case, label band, card. Verification results land on it:
// the scan line steps down one band per check, a certificate mismatch is struck through on
// the label, and the seal presses on (or lifts off) the label's right edge.
import type { CertMismatch } from "@/lib/shared/checks";
import type { CardFace } from "@/lib/shared/cards";
import { BlockedIcon } from "../icons";
import { Sparkles } from "../Sparkles";
import { CindermawArt, PebblewhiskArt } from "./CardArt";
import { RevokedMark, VerifiedSeal } from "./Seal";
import type { Network } from "@/lib/shared/chain-types";
import s from "./Slab.module.css";

export type SealState =
  | { kind: "none" }
  /** `fresh`: pressed during this visit, so it plays the sparkle burst (once). */
  | { kind: "verified"; tier: number; network: Network; fresh?: boolean }
  /** The verified seal coming off, just before the revoked mark. */
  | { kind: "lifting"; tier: number; network: Network }
  | { kind: "revoked" };

export interface ScanState {
  /** Band index 0..bands-1 currently under the scan line, or null when idle. */
  band: number | null;
  bands: number;
  failed: boolean;
}

/** Fixed bars derived from the certificate number, so the barcode is stable per card. */
function barcode(cert: string): { rects: { x: number; w: number }[]; width: number } {
  const widths: number[] = [];
  for (const ch of cert.replace(/[^A-Za-z0-9]/g, "")) {
    const c = ch.charCodeAt(0);
    widths.push(1 + (c % 3), 1 + ((c >> 2) % 2));
  }
  const rects: { x: number; w: number }[] = [];
  let x = 0;
  widths.forEach((w, i) => {
    if (i % 2 === 0) rects.push({ x, w });
    x += w + 1;
  });
  return { rects, width: x };
}

export function Slab({
  card,
  seal,
  scan,
  mismatch,
  foilAngle,
  foilStrength,
}: {
  card: CardFace;
  seal: SealState;
  scan: ScanState;
  mismatch: CertMismatch | null;
  foilAngle?: number;
  foilStrength?: number;
}) {
  const code = barcode(card.certificate);
  return (
    <figure className={s.root} aria-label={`${card.name} slab, ${card.grader} grade ${card.grade}`}>
      <div className={s.slab}>
        <div className={s.label}>
          <div className={s.labelMain}>
            <p className={s.grader}>{card.grader}</p>
            <p className={s.cardName}>
              {card.name}
              {card.variant ? <span className={s.variant}>, {card.variant.toLowerCase()}</span> : null}
            </p>
            <dl className={s.meta}>
              <div>
                <dt>Set</dt>
                <dd>{card.set}</dd>
              </div>
              <div>
                <dt>Card</dt>
                <dd className="num">{card.number}</dd>
              </div>
            </dl>
          </div>
          <div className={s.gradeBox}>
            <span className={`${s.grade} num`}>{card.grade}</span>
            <span className={s.gradeWord}>{card.gradeWord}</span>
          </div>
          <div className={s.certRow}>
            <span className={`${s.cert} ${mismatch ? s.certStruck : ""}`}>
              <span className="sr-only">Certificate </span>
              <code>{card.certificate}</code>
            </span>
            <svg className={s.barcode} viewBox={`0 0 ${code.width} 10`} preserveAspectRatio="none" aria-hidden>
              {code.rects.map((r) => (
                <rect key={r.x} x={r.x} y="0" width={r.w} height="10" fill="currentColor" />
              ))}
            </svg>
          </div>
        </div>

        {mismatch && (
          <p className={s.mismatch} role="note">
            <BlockedIcon size={18} className={s.mismatchIcon} />
            <span>
              Grading certificate says <code>{mismatch.certificate}</code>. Vault receipt says <code>{mismatch.vaultReceipt}</code>.
            </span>
          </p>
        )}

        <div className={s.well}>
          <div className={`${s.card} ${card.art === "cindermaw" ? s.cardEmber : s.cardStone}`}>
            <div className={s.cardTop}>
              <span className={s.cardTitle}>{card.name}</span>
              <span className={`${s.cardNo} num`}>{card.number}</span>
            </div>
            <div className={s.art}>{card.art === "cindermaw" ? <CindermawArt foilAngle={foilAngle} foilStrength={foilStrength} /> : <PebblewhiskArt />}</div>
            <p className={s.flavor}>
              {card.art === "cindermaw"
                ? "Sleeps in cooling lava and wakes when the tide turns warm."
                : "Gathers moss on purpose. Rolls downhill when startled."}
            </p>
            <p className={s.cardSet}>{card.set}</p>
          </div>
          <div className={s.sealSpot} aria-live="polite">
            {seal.kind === "verified" && (
              <div key="v" className={seal.fresh ? s.sealIn : s.sealStill}>
                <VerifiedSeal tier={seal.tier} network={seal.network} />
                {seal.fresh && <Sparkles count={12} />}
              </div>
            )}
            {seal.kind === "lifting" && (
              <div key="l" className={s.sealOut}>
                <VerifiedSeal tier={seal.tier} network={seal.network} />
              </div>
            )}
            {seal.kind === "revoked" && (
              <div key="r" className={s.revokedIn}>
                <RevokedMark />
              </div>
            )}
          </div>
        </div>

        {scan.band !== null && (
          <span
            className={`${s.scan} ${scan.failed ? s.scanFailed : ""}`}
            style={{ top: `${((scan.band + 0.5) / scan.bands) * 100}%` }}
            aria-hidden
          >
            <span className={s.sweep} />
          </span>
        )}
      </div>
    </figure>
  );
}
