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

## 2026-11-28: collection screen, loop iterations 1–3

- Kept the plan: one felt band holding both slabs, plain listing lines under each, aligned
  by one shared two-column grid; Cindermaw's foil and a slight tilt follow the pointer (static
  with reduced motion).
- Iteration 1: at 1440×900 only the card names were above the fold.
- Iteration 2: slabs 320 → 260px, case padding 56 → 40px, lede cut to one line. Listings now
  wrapped at the slab's 260px and pushed the button off screen.
- Iteration 3: listing text may run 360px wide into the gap, still on the slab's left edge;
  grader dropped from the grade line (it is on the slab label). Everything fits at 1440×900;
  390 keeps two thumbnails side by side with listings under them. Stopped.
- Status line reads the chain adapter: "Verified on Solana, tier 3" (with the Simulated tag in
  simulated mode) or "Not inspected yet".

## 2026-11-28: auditor screen, loop iterations 1–3

- Kept: proof column (7/12) and replay column (5/12); the path drawn as a spine from the record
  up to the root, revealed bottom-up at 280 ms per hash, then the root locks against the
  on-chain root (the one motion moment; instant with reduced motion). Full 64-hex hashes are
  shown, because they are real code.
- Iteration 1: the root row repeated the last level's hash (the last step *is* the root). The
  last step's sibling now sits on the root row.
- Replay showed "Code version: Differs" because the running API predated HEAD. Correct
  behaviour, not a UI bug; restarted the API at a clean HEAD and it reads all 7 match.
- Iteration 2: for the forged pack the root row turned green ("matches the report's root"),
  which read as a pass beside a failed pack. Now neutral (ink outline), with the copy "The record
  is in this report. The report failed, so its root is not on Solana."; the record's `failed`
  status carries the red. The replay "nothing to compare" state was a block of bold red for an
  expected outcome; now a calm note.
- Iteration 3: nothing material at 1440 or 390. Stopped.

## 2026-11-28: property view and Reset demo

- Property view kept simple, as asked: the card screen with a survey sheet (plot outline,
  neighbours dashed, road, north arrow) in place of the slab. Same column, same choreography,
  same seal and revoked mark. Verbs follow the object: "Inspect property", "Buy unit", "Per unit".
- Collection gets one quiet line under the cards: "The same checks work for property."
- One loop pass at 1440 and 390; the only fix was "Per share" on the property verdict.
- Reset demo: simulated clears the simulated chain; devnet republishes each inspected asset's
  clean pack (reconcile refreshes the attestation) and deletes nothing.
