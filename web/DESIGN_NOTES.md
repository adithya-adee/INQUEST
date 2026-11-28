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

## 2026-11-28: visual overhaul, "Jamun and mint" (v2)

Why: v1 worked but read as too plain and serious (mostly white, no charm) for a demo meant to feel
fun, magical and collectible. Functionality, routes, the chain adapter and tests are unchanged; the
only behaviour additions are visual (an "owned" share count, an explanatory blocked headline).

Process:
- Built two variations on the card screen behind a temporary `?look=` switch. **A, Midnight vault:**
  jamun night `#1F0D26`, Syne, squared 12px shapes, a capitalised label-style stamp. **B, Night
  market:** lifted jamun `#341443`, Shrikhand, pill buttons, tilted pack options, a rounded sticker
  stamp, stars on the case. **B chosen.** Removed the switch, look A and Syne.
- Rejected in A: Syne is so wide that "Cindermaw," wrapped on the slab label and headings ran long.

Palette (checked to WCAG AA with a contrast script; table in DESIGN_PLAN.md §1):
- Chili `#FF5A5F` → `#FF7B80` for headroom on jamun surfaces.
- Deep mint `#1FA77A` → `#0B6B4C` on light chips (`#1FA77A` on a pale chip is ~2.9:1).
- Secondary text is lavender `#E3CFEE`; jamun bloom (~3.3:1 as text) is for borders only.

Card screen, after the choice:
- Shrikhand restricted to headings, card names, the verdict word and the stamp. The slab grade went
  back to Schibsted 900; buy-panel headings use Schibsted 800 (in Shrikhand, "This card's verification
  was revoked" wrapped to three heavy lines at 390 and competed with the stamp).
- The blocked sticker became two lines, "Blocked" at 60px over "by Solana", with the error name in a
  chip: the largest, boldest element in the blocked state. "Not verified" stepped down to 31px.
- The blocked panel heading now explains what happened (`blockedHeadline`: revoked, never published,
  expired, stale, wrong asset, checks not passed, wrong issuer...) and never repeats the stamp. Tests
  in `test/copy.test.ts`; the shoot script and docs/web-demo.md updated from the old text.
- Drake recoloured to jewel tones (ruby, sapphire, emerald, amethyst, topaz, gold). The foil was
  washing it to pastel pink: strength 0.28 on the card screen, 0.45 on the collection.
- The next action is the only mint button: Inspect until the seal is on, then Buy (with one invitation
  glow). The stamp is no longer `aria-hidden`; its words are real text with spaces between spans.

Collection: cards fan out onto the starry case on load; Cindermaw's foil and a pointer-following
holographic sheen (color-dodge band plus a highlight) with a slight tilt. Round 1: foil 0.7 plus sheen
washed the drake out, and the 49px title pushed Inspect below the fold; foil 0.45, sheen 0.4, title
39px, tighter case padding.

Auditor: hashes link up level by level (bead pops, mint link draws up); the root glows mint when it
locks; the record panel is cream label stock; replay sits in a surface panel. Survey and certificate
numbers stay in mono (codes), not Shrikhand.

Property: survey sheet recoloured for jamun; same sparkles, peel and sticker as the card.

Reduced motion: every moment (fan-out, scanner, row light-up and flash, seal press and sparkles, invite
glow, owned token, peel, slam, shake, proof link-up, root glow) has a still version with the same
information.

## 2026-11-28: chain mode, enclave publish, neutral check states

- `CHAIN_MODE=devnet` became `chain`; the seal names the network (SIMULATED, LOCALNET, DEVNET).
- Check rows: only `failed` is chili. `manual_review` (Needs review), `not_checked` (Not checked) and
  `source_unavailable` (Source unavailable) share one muted style with a bloom bar and differ by icon
  and word. C08 appears as "Issuer signatures" only when the report has it.
- Empty rows before a run say "Waiting" (dashed placeholder icon), so "Not checked" only ever means a
  real `not_checked` result.

## 2026-11-28: v3 plan, verification layer (not built yet)

Why: the app looked like a card marketplace, so INQUEST read as the shop. INQUEST is a verification
layer, like a certificate authority: issuers submit evidence, INQUEST stamps the result on Solana,
other apps call `require_verified`. The judge has to see that in seconds.

Planned (DESIGN_PLAN.md §0 and §5):
- Three labelled spaces: INQUEST Console (issuers), Partner marketplace (Tidemark, a third-party demo
  app), Auditor. Home is one sentence and three doors.
- The marketplace keeps the slabs and the blocked stamp but loses every inspect and upload control; a
  cream partner bar and its own header make it clearly not INQUEST. A small note shows the one
  `require_verified` call it makes.
- The Console takes a zip (drop zone or sample), inspects it, and publishing becomes an explicit
  "Publish to Solana" button that says what it will do (create, refresh, revoke).
- Demo view: two iframes of the real pages side by side at 1440px; the marketplace badge updates live
  over a BroadcastChannel when the Console publishes.

Rejected while planning (see DESIGN_PLAN.md §8.2): a marketing hero with three identical feature cards,
numbered upload/inspect/publish steps, "Powered by INQUEST" chrome on the marketplace, auto-publish
after inspect, a re-implemented split screen, Console stat tiles, a cloud-upload drop zone.

## 2026-11-29: Console intake in an "Inspect a pack" dialog

Why: the product owner's note. The drop zone, Inspect pack and a 20-row sample list filled the left
column, so in /demo (Console at ~700px) the checks and Publish were below the fold and the take
needed a scroll.

Built (DESIGN_PLAN.md §5.2):
- The intake (drop zone and "Use a sample", with Use and Download) moved into a native modal
  `<dialog>`, "Inspect a pack". Choosing is the intent: a valid zip or a sample's Use closes it and
  the inspection starts at once; there is no separate Inspect click. A pre-check error keeps it open
  with the chili line; a server error (bad zip, manifest, API down) reopens it with the message.
- Accessibility by hand on top of `showModal()`: `aria-modal`, labelled and described, focus to the
  drop zone, Tab wraps, Esc / Close / backdrop close, focus back to the opener, page scroll locked.
- The page is only the inspection: empty state with the mint **Inspect a pack**; then a head row
  (asset, ID and pack file, **Inspect another pack**) and one row of case, checks + verdict, and On
  Solana. On Solana shows from the start ("Waiting for the checks.", Publish disabled) so nothing
  jumps when the verdict lands. Assets on Solana sits below.
- Columns follow the container (`@container`), not the viewport: the /demo pane is an iframe. At
  1440 three columns; in the ~700px pane case and checks side by side with On Solana full width
  under them (text left, button right); one column under 560px.

Loop:
- Iteration 1: in the /demo pane the verdict's figures wrapped (tier on a second line), the head
  row's button pushed the pack name to two lines, and a failed report put Publish below 790px.
- Iteration 2: case 4 / checks 8 in the pane, NAV figures one step down there (20px), the pane's
  title at 25px and **Inspect another pack** one size down (42px, 13px text). Measured with every
  sample kind: Publish's bottom at 691–741px of 790 before publishing; the publish result fits after.
- Found by the jsdom test: **Inspect another pack** was `disabled` while a pack is read, so focus
  had nowhere to return when the dialog closed. It's `aria-disabled` now (still focusable, click
  ignored); `.btn[aria-disabled="true"]` looks like `.btn:disabled`.

Rejected:
- Opening the dialog by itself on first visit: in /demo the first frame would be a dialog over the
  Console instead of the two apps side by side, and opening it is a good narrated first action.
- An entrance animation (fade and scale): chrome stays still; the inspection is the moment. No motion
  means nothing to switch off for reduced motion.
- A wizard (Upload, Review, Confirm) inside the dialog: the stepper template, and one more click.
- Two mint buttons: the button lives either in the empty state (mint) or in the head row (plain),
  never both; Publish to Solana is the mint button once a report is in.

Trade-offs: the slab in the /demo pane is smaller (~165px wide) so Publish fits; in chain mode the
publish result adds transaction links, which can push the bottom of the On Solana panel a few
pixels past the pane after publishing (the button and result line stay in view).
