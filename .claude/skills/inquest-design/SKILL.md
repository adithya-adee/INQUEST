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
**"verified passes, forged gets blocked by Solana"** unmistakable. Everything else is quieter than that.

## Design process (before any code)

1. Write a compact plan in `web/DESIGN_PLAN.md`:
   - 4–6 named colours with hex values and the role of each (surface, ink, verified, blocked, etc.).
   - Typefaces (one or two families) and the role of each, with a type scale.
   - Layout concept per screen, with an ASCII wireframe.
   - Alignment system (grid, column widths, gutters).
   - Three to five principles specific to this product.
2. Review the plan against the generic traits below and against "what would a template do here?".
   Revise anything that reads templated, and record what changed and why.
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

- One or two deliberately chosen families, not the usual defaults (no Inter, Roboto, Arial,
  system-ui as the identity face, no Space Grotesk or Playfair by reflex). Self-host via `next/font`.
- A clear type scale (for example 5–6 steps on a fixed ratio). Use weight and size for hierarchy before colour.
- Lines under 80 characters. Numbers in tables and NAVs use tabular figures.

## Motion

- One orchestrated moment per screen, not scattered effects.
- No fade-and-slide on every section. Content that is simply there should just be there.
- Motion that responds to a user action (press, toggle, result arriving) is fine.
- Always respect `prefers-reduced-motion`: replace movement with instant state changes or a short
  opacity change, and keep the information identical.

## Where boldness goes

Spend boldness in one place: **the card slab and the verification moment** (checks arriving, the
verdict, the stamp, and the blocked purchase). Keep navigation, chrome, tables and secondary
screens calm and plain.

## Copy

- Plain, active, sentence case, written from the user's point of view.
- Buttons say exactly what happens: "Inspect card", "Buy share", "Reset demo". The same name carries
  through the flow (if the button is "Inspect card", the screen is not later called "Audit").
- Errors say what happened and how to fix it ("The evidence API isn't running. Start it with
  `pnpm --filter @inquest/evidence-api start`, then try again.").
- Anything on-chain that is mocked is labelled **Simulated**. A mock is never presented as real.
- No real-world IP: every creature, set, grading service, vault and marketplace name is invented.

## Quality floor

- Responsive down to 390px wide with no horizontal scroll.
- Visible keyboard focus on every interactive element.
- Text contrast at least WCAG AA (4.5:1 body, 3:1 large text and UI). Verified and blocked states
  are not conveyed by colour alone: pair colour with an icon, a word, or both.

## Running notes

Keep `web/DESIGN_NOTES.md` up to date: what was tried, what was kept, what was rejected and why.
Append after each loop iteration (see the `inquest-loop` skill).
