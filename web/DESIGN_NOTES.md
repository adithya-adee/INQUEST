# Design notes

Running log for the demo frontend: what was tried, kept and rejected. See DESIGN_PLAN.md for the plan.

## 2026-11-28: plan

- Tried: dark page with a bright green accent; hero headline; check cards in a grid; numbered steps;
  Space Grotesk. All rejected in the self-review (DESIGN_PLAN.md §8) as generic tells.
- Kept: light Fog page with one dark Felt case; Schibsted Grotesk plus Plex Mono for codes only; the
  slab as hero; check results echoed on the slab label; one choreographed sequence per screen.
- Pending your approval: the plan, and the paced reveal of checks (§9.1).

## 2026-11-28: plan approved

- Paced reveal at 350 ms per check, with the API's real run time shown beside the list
  ("Checked in 29 ms. Results paced for viewing.").
- Failed purchases in devnet mode will be sent with preflight skipped so they land as failed
  transactions with signatures (step 6).

## 2026-11-28: card screen, loop iterations 1–3

Iteration 1 (first build):
- The acrylic case read as a grey phone: heavy tint, large radius, an inner ring.
- The seal's arc text overflowed its path ("RIFIED ON SOLA").
- The certificate number, the crux of the forgery, was 12px; its strike was invisible.
- Tabular figures in Schibsted space out "." and "," ("$120 . 00"). Rejected for display
  figures; kept only for the changing ms counter (`.tnum`). Deliberate deviation from "NAVs use
  tabular figures": there is no column to align, and the spacing read as a rendering bug.
- 1440×900: the Buy result sat below the fold.
- 390: the header overflowed by 19px; "Halden Vault Co.." doubled its period.
- Next's dev indicator overlapped the slab (turned off).

Iteration 2:
- Fixed seal sizing, the cert size and strike, figures, header (short "Simulated" tag and
  chevron-only back link under 640px), the copy, and tightened row spacing.
- The Buy result now scrolls into view (nearest, smooth unless reduced motion), so the blocked
  panel and the slab share the frame at 1440×900.
- Still a wide bezel: `cqi` on the container element itself resolves against the viewport, not
  itself. Moved `container-type` to an outer figure.
- The verdict's figures wrapped into a two-row cluster beside the word; the Revoked mark covered
  the forgery note.

Iteration 3:
- Figures moved under the verdict word in one row; the Revoked mark sits lower than the seal,
  clear of the note. Back link has an accessible name when only the chevron shows.
- Critique found nothing material at 1440, 390 or with reduced motion. Stopped.

Kept: one choreography per run (scan line by band, rows, verdict, seal press or lift); the
forgery shown on the slab (struck certificate plus the note quoting both documents); the blocked
panel naming the decider, the error and the program.
