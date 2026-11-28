---
name: inquest-design
description: Design system and design process for the INQUEST demo frontend (web/). Use before planning, building or reviewing any screen, component, copy or motion in web/, and when critiquing screenshots.
---

# INQUEST design

## Subject and audience

INQUEST is a verification layer for real-world assets: graded trading-card collectibles and property.
It checks the documents behind an asset, computes its NAV, and a Solana program refuses any asset
without a valid, passing attestation.

The audience is hackathon judges watching a 3-minute video. They see each screen for a few seconds,
often at reduced size, and never use the app themselves. The UI has one job: make
**"verified passes, forged gets blocked by Solana"** unmistakable, and it should feel **fun, magical
and collectible** while doing it.

## Direction: "Jamun and mint"

A night-market collectors' vault. A rich jamun-purple world where the cards glow; fresh mint means
verified and marks the next action; chili means blocked. Tokens live in `web/app/globals.css`;
the full palette with contrast ratios is in `web/DESIGN_PLAN.md`.

| Role | Token | Hex |
|---|---|---|
| Page | `--bg` | `#341443` |
| Panels, display case | `--surface`, `--case` | `#45195A`, `#55236C` |
| Borders, foil tints (never body text) | `--bloom` | `#B07ACB` |
| Text, secondary text | `--text`, `--muted` | `#FBF4FF`, `#E3CFEE` |
| Verified, primary action | `--mint` (text on it: `--on-mint` `#1F0D26`) | `#9FF2CF` |
| Verified on light chips | `--ok-ink` on `--ok-chip` | `#0B6B4C` on `#DDFBEE` |
| Blocked, failed | `--bad` (on light paper: `--bad-ink` `#B3262B`) | `#FF7B80` |
| Slab label stock | `--paper` / `--paper-ink` | `#FBF4FF` / `#1F0D26` |

- **Shrikhand** (display) for page and section headings, card names, the verdict word and the blocked
  stamp only. **Schibsted Grotesk** for everything readable, including panel headings and buttons.
  **IBM Plex Mono** only for real codes (hashes, addresses, certificate and survey numbers, error names).
- **Chunky, tactile buttons** (`.btn`, `.btnMint`): pill shape, a 6px darker underside that shrinks on
  press, lift on hover. The next action is the mint button: Inspect until a seal is on, then Buy.
- **Texture, not washes:** fine grain over the page; a soft mint glow and a scatter of stars only on
  the display case behind the featured slab. No gradients elsewhere in the UI.

## Design process (before any code)

1. Write or update a compact plan in `web/DESIGN_PLAN.md`: named colours with roles and contrast,
   typefaces and their roles with a type scale, layout per screen, alignment system, and three to
   five product-specific principles.
2. Review it against the generic traits below and against "what would a template do here?". Record
   what changed and why.
3. Only then write code.

## Generic AI-design traits to avoid

Avoid these unless deliberately chosen, with the reason written in the plan:

- Cream background with a serif display face and a terracotta accent.
- Near-black background with a single acid-green accent.
- Newspaper-style hairline-rule layouts.
- Identical rounded cards with the same soft shadow, and gradient washes.
- ALL-CAPS eyebrow labels over every heading.
- Middle-dot meta strings ("Grade 9.5 · Vault · 2026").
- Monospace for small labels (monospace is fine for hashes and addresses, which really are code).
- "→" appended to buttons.
- Numbered 01/02/03 markers, unless the content really is a sequence.
- Accenting one word in a headline with colour or italics.

## Typography

- One display face with personality (Shrikhand), one highly readable face (Schibsted Grotesk), and a
  mono for codes. Self-host via `next/font/local` from Fontsource packages: nothing is fetched at
  runtime.
- A clear type scale (1.25 ratio from 16px). Use weight and size for hierarchy before colour.
- Body text stays easy to read in a 1080p video: 16px minimum, cream on jamun.
- Lines under 80 characters. Changing counters use tabular figures; display figures use lining.

## Motion: one delightful moment per screen

- **Collection:** the cards fan out onto the case on load, then settle. Cindermaw's foil and a
  holographic sheen follow the pointer.
- **Inspect:** a mint scanner sweeps the slab; each check row lights up mint as it passes.
- **Verified:** the mint seal stamps on with one burst of sparkles; Buy turns mint and invites a press.
- **Buy allowed:** a mint share token slides into a "You own 1 share" row (labelled as a demo purchase).
- **Forgery:** the failing row flashes chili; the seal peels off and drops away; Revoked replaces it.
- **Blocked:** a big chili "Blocked by Solana" sticker slams onto the Buy button with a short shake and
  the gate error name. This is the most important moment: in the blocked state the sticker is the
  largest, boldest element on screen.
- **Auditor:** proof hashes link up level by level; the root glows mint when it locks to the chain.
- Nothing else moves. Every animation has a calm still version under `prefers-reduced-motion`, with
  identical information.

## Where boldness goes

The slab, the verification moment and the blocked stamp. Navigation, chrome, tables and secondary
screens stay calm.

## Copy

- Plain, active, sentence case, written from the user's point of view.
- Buttons say exactly what happens: "Inspect card", "Buy share", "Reset demo". The same name carries
  through the flow.
- Errors say what happened and how to fix it.
- The blocked panel explains why ("This card's verification was revoked"); it never repeats the stamp.
- Anything on-chain that is mocked is labelled **Simulated**. A mock is never presented as real.
- No real-world IP: every creature, set, grading service, vault and marketplace name is invented.

## Quality floor

- Responsive down to 390px wide with no horizontal scroll.
- Visible keyboard focus (mint outline) on every interactive element.
- Text contrast at least WCAG AA (4.5:1 body, 3:1 large text and UI). Verified and blocked states are
  never colour alone: pair colour with an icon, a word, or both.

## Running notes

Keep `web/DESIGN_NOTES.md` up to date: what was tried, what was kept, what was rejected and why.
Append after each loop iteration (see the `inquest-loop` skill).
