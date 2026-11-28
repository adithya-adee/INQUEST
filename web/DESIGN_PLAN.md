# INQUEST demo frontend: design plan

Audience: judges watching a 3-minute video. One message: **a verified card can be bought; a forged
slab is blocked by a Solana program.** It should feel **fun, magical and collectible** while saying it.

Invented world (no real IP): the marketplace is **Tidemark**, which also keeps the fractional share
register. Cards are from the **Stormglass Genesis** set, graded by **Vaultline Grading**, held at
**Halden Vault Co.** Cards: **Cindermaw** (holographic, 1st edition, grade 9.5, for sale) and
**Pebblewhisk** (ordinary, grade 8.5). All of it matches the backend fixtures.

**Direction (v2, current): "Jamun and mint".** A night-market collectors' vault: a rich jamun-purple
world (jamun is the deep purple Indian blackberry) where the cards glow, fresh mint means verified and
marks the next action, and chili means blocked. It replaced v1's pale "grading lab" look (fog, slate
and verdigris), which read as too plain and serious for a demo. Two variations were built on the card
screen ("Midnight vault", darker with Syne; "Night market", brighter with Shrikhand); Night market was
chosen. See DESIGN_NOTES.md.

## 1. Palette

| Name | Token | Hex | Role |
|---|---|---|---|
| Jamun night | `--bg` | `#341443` | Page. Fine grain on top. |
| Jamun | `--surface` / `--case` | `#45195A` / `#55236C` | Panels; the display case (stars, bloom rim, mint glow behind the slab). |
| Jamun bloom | `--bloom` | `#B07ACB` | Borders, rims, foil tints, focus-adjacent accents. Never body text. |
| Soft cream | `--text` | `#FBF4FF` | Text. Also the slab label stock (`--paper`). |
| Lavender | `--muted` | `#E3CFEE` | Secondary text (bloom is too dark for text). |
| Mint | `--mint` | `#9FF2CF` | Verified; the primary (next) action; highlights. Text on mint: `#1F0D26`. |
| Deep mint | `--ok-ink` | `#0B6B4C` | Verified text on light chips (`#DDFBEE`). |
| Chili | `--bad` | `#FF7B80` | Blocked, failed. On light paper: `#B3262B`. Always with a word and an icon. |

Contrast (WCAG 2, measured):

| Pair | Ratio |
|---|---|
| cream on jamun night / on case | 14.68 / 10.57 |
| lavender on jamun night / on surface | 10.87 / 9.37 |
| mint on jamun night / on surface | 12.11 / 10.44 |
| chili on jamun night / on surface | 6.33 / 5.45 |
| jamun night on mint (buttons), on chili (stamp) | 14.05 / 6.63 |
| deep mint on mint chip | 5.93 |
| ink on label paper; bloom-dark (`#6E3488`) on label | 17.04; 7.76 |
| bloom border on jamun night (UI, 3:1) | 4.89 |

Refinements to the starting palette: chili `#FF5A5F` became `#FF7B80` for headroom on jamun
surfaces; deep mint `#1FA77A` became `#0B6B4C` on light chips (`#1FA77A` on a pale chip is about
2.9:1, failing AA); secondary text uses lavender, since jamun bloom as text is about 3.3:1.

- Gradients appear only inside card art, the foil, the scanner's short trail, and the soft glow behind
  the featured slab. No gradient washes on the page or panels.

## 2. Typography

- **Shrikhand** (display, OFL, by an Indian type designer; heavy and joyful) for page and section
  headings, card names (slab label, card, listings), the verdict word and the blocked stamp. Nothing
  else, so it stays special.
- **Schibsted Grotesk** (variable) for everything readable: body, buttons, check rows, panel headings,
  the slab grade.
- **IBM Plex Mono** only for real codes: certificate and survey numbers, hashes, addresses, signatures,
  gate error names.
- Scale (1.25 from 16px): 13 / 16 / 20 / 25 / 31 / 39 / 49, plus 60px used once: the blocked stamp.
- All fonts load from Fontsource packages via `next/font/local`; nothing is fetched at runtime.

## 3. Grid and alignment

- 12 columns, max width 1200px, 24px gutters. 16px side gutters below 640px.
- The card stage uses 7 columns for the slab and 5 for the verification column. At 390px they stack:
  slab first, then the column.
- Everything is left-aligned on one baseline per column. Nothing is centred except the slab inside
  its case.

## 4. Principles

1. **The slab is the hero.** No marketing headline. The object being verified fills the frame.
2. **Evidence shows up on the object.** A check's result and a forgery's mismatch appear on the slab
   label, not in a detached table.
3. **One button name per action, start to finish.** "Inspect card", "Buy share", "Check a record",
   "Replay pack", "Reset demo".
4. **Say who decided.** "Blocked by Solana", with the program and error name, never just "Error".
5. **Simulated is labelled where it happens.** Every mocked on-chain step carries a "Simulated" tag
   next to it, not a footnote.
6. **Delight carries meaning.** Every flourish marks a state change the judge must notice: mint
   lights for passing checks, sparkles for the seal, a token for an owned share, a peel for revocation,
   a slam for the block. Nothing animates for decoration alone.
7. **The next action is mint.** Exactly one mint button at a time: Inspect until verified, then Buy.

## 5. Screens

### 5.1 Collection (`/`)

```
+------------------------------------------------------------------+
| Tidemark                         Checked by INQUEST   Reset demo |
+------------------------------------------------------------------+
| Graded cards                                                     |
| +================== Jamun case =================================+ |
| |   +--------+            +--------+                           | |
| |   | label  |            | label  |                           | |
| |   |  art   |            |  art   |                           | |
| |   |  (holo)|            |        |                           | |
| |   +--------+            +--------+                           | |
| +===============================================================+ |
|  Cindermaw, holographic          Pebblewhisk                      |
|  Stormglass Genesis 1st Ed.      Stormglass Genesis               |
|  Grade 9.5                       Grade 8.5                        |
|  400 shares, $120.00 each        Not for sale                     |
|  [Inspect card]                  View card                        |
|                                                                   |
|  Also verified by INQUEST: a property in Mumbai  View property    |
+------------------------------------------------------------------+
```

- The case is the starry jamun band; the slabs sit on it at physical proportions.
- Listing details are plain typographic lines under each slab, not cards in boxes.
- **Motion moment:** on load the two cards fan out from a stack onto the case, overshoot and settle.
  After that, Cindermaw's foil and a holographic sheen across its slab follow the pointer, with a
  slight tilt. With reduced motion the cards are simply there and the foil is static.

### 5.2 Card (`/card/INQ-CL-2026-0001`): inspect, stamp, buy, forgery

One screen, so the video shows the same slab and the same Buy button before and after the forgery.

```
+------------------------------------------------------------------+
| Tidemark  < Collection                               Reset demo  |
+---------------------------------------+--------------------------+
|                                       | Cindermaw, holographic   |
|  +================ Jamun =======+    | 400 shares, $120.00 each |
|  |   +-----------------------+   |    |                          |
|  |   | VAULTLINE label       |   |    | Evidence pack            |
|  |   |  9.5  Cindermaw       |   |    | (o) As listed (7 docs)   |
|  |   |  Cert VLG-48213907    |[S]|    | ( ) Forged slab          |
|  |   +-----------------------+   |    | ( ) Upload a pack...     |
|  |   |                       |   |    | [Inspect card]           |
|  |   |   card art            |   |    |                          |
|  |   |   (scan line passes)  |   |    | Owner matches         ok |
|  |   +-----------------------+   |    | Certificate matches   ok |
|  +===============================+    | ...                      |
|                                       | Verified   NAV $48,000   |
|                                       | Tier 3     $120.00/share |
|                                       |--------------------------|
|                                       | Verified on Solana       |
|                                       | Simulated  | attestation |
|                                       | [Buy share]              |
+---------------------------------------+--------------------------+
```
`[S]` is the stamp position on the label.

**Inspect.** The server route uploads the chosen pack to the evidence API and runs it. Check rows
appear in order. Each row is plain text (name, result word, icon), with the detail one click away.
At the same time a thin scan line steps down the slab, one band per check.

**Verdict.** "Verified" at 49px Shrikhand in mint, with the NAV and per-share NAV beside it.

**Stamp.** On PASS, publish runs. A round seal reading "Verified on Solana, tier 3" presses onto the
label (a scale from 1.08 to 1 with a short settle). Under the seal: the attestation address and an
Explorer link (`cluster=devnet`). In mock mode, the link is replaced by a "Simulated" tag and the
text "No transaction sent".

**Buy.** "Buy share" calls checkGate. If allowed: "Purchase allowed by Solana" with the transaction
link (or "Simulated").

**Forgery.** The presenter picks "Forged slab" and presses the same "Inspect card".
- The C03 row flashes, then stays, chili: "Certificate doesn't match the vault receipt."
- On the slab label the certificate number gets a strike, with a note beneath it: "Grading
  certificate says VLG-48213970. Vault receipt says VLG-48213907."
- Publish runs with the FAIL report, which revokes. The seal lifts off and is replaced by an outlined
  "Revoked" mark.
- The same "Buy share" button now returns: **"Purchase blocked by Solana"**, then the error name
  `AttestationMissing` (6000), "require_verified refused this asset", and the gate program address.
  The 60px chili sticker slams onto Buy; the panel below explains why. This is the strongest moment in the video.

**Motion moment (v2):** a mint scanner sweeps the slab one band per check while each row lights up
mint (or flashes chili); the verdict lands; the mint seal stamps on with one burst of sparkles and Buy
turns mint with a single invitation glow. Buy allowed slides a mint share token into a "You own 1
share" row (labelled as a demo purchase, no payment). The forgery replays the scan with the other
ending: the failing row flashes chili, the seal peels from a corner and drops away, Revoked lands.
Then the same Buy gets a 60px chili **Blocked by Solana** sticker slammed onto it, with a short shake
and the gate error name: the largest, boldest element on screen. The panel below explains why
("This card's verification was revoked") instead of repeating it. With reduced motion every state is
reached instantly (no scanner, sparkles, peel, slam or shake); the information is identical.

### 5.3 Auditor (`/card/INQ-CL-2026-0001/audit`)

```
+------------------------------------------------------------------+
| Tidemark  < Cindermaw                                Reset demo  |
+------------------------------------------------------------------+
| Check a record                                                   |
| Record  [C:C03 Certificate matches v]   [Check a record]         |
|                                                                  |
|   evidence root  b451...84bf   = on-chain root   (Simulated)     |
|        ^                                                         |
|   node 3c9a...                                                   |
|        ^                                                         |
|   node 81fe...                                                   |
|        ^                                                         |
|   leaf  de08...   salt 122a...   record {status: verified,...}   |
|                                                                  |
| Replay pack                                                      |
| [Replay pack]                                                    |
|   asset_id        match     inputs_hash     match                |
|   evidence_root   match     overall         match                |
|   tier            match     nav_total_minor match                |
|   code_hash       match                                          |
+------------------------------------------------------------------+
```

- The proof comes from `GET /packs/{id}/proof/{record}` via a server route. It's verified in the
  browser with the same algorithm as `verifyProof`, so the browser checks it rather than trusting
  the server.
- Replay runs server-side (`replay()` from evidence-api, devnet source when real, local report
  source in mock mode, labelled).
- **Motion moment:** the proof hashes link up level by level (each bead pops and its mint link draws
  up to the level above), ending at the root, which locks against the on-chain root and glows mint.
  With reduced motion, the full path is shown at once.

### 5.4 Property (`/property/INQ-IN-2026-0001`)

The card screen's layout with a drawn plot outline (survey MND/112/4B) in place of the slab. Same
verification column, same choreography, quieter. It shows the system is general: the same seven
check slots, different documents.

### 5.5 Reset demo

A text button in the header on every screen. It asks once ("Reset the demo? This restores the
listed state."), then:
- mock mode: clears the simulated chain state;
- real mode: publishes the clean pack again (reconcile refreshes the attestation). It never deletes
  anything else.

## 6. The card slab

- About 3:5, with a clear acrylic case over the jamun case: two highlight lines, a 1px bevel with a
  faint mint inner rim, and one soft drop shadow so it floats on the case.
- **Label band** (top 22%): "Vaultline Grading", the grade large (Schibsted 900), the card name in Shrikhand,
  set and number as a two-row definition list, the certificate number in Plex Mono, and an invented
  barcode made of fixed bars derived from the certificate number.
- **Card art** (original SVG, built in code):
  - Cindermaw: an ember drake of jewel-toned plates (ruby body, sapphire and emerald wings, amethyst
    back wing, topaz belly, gold crest) under a starry jamun sky with a lava river, plus a holographic
    foil clipped to the plates (subtle on the card screen, strong on the collection).
  - Pebblewhisk: a round, stone-furred creature in pastel slate and mint moss, with blush cheeks,
    shiny eyes and a pink mushroom; no foil.
- **Seal:** circular mint sticker with jamun-night lettering and a soft mint glow, set across the
  label/card boundary on the right like a real sticker. Revoked: a dashed chili ring on cream.

## 7. Chain interface (server only, in `web/`)

```ts
interface ChainAdapter {
  mode: "simulated" | "devnet";
  publish(packId: string): Promise<{ action: "create" | "refresh" | "revoke" | "noop" | "unchanged";
    attestation: string; signatures: string[] }>;
  getAttestation(assetId: string): Promise<AttestationView | null>;
  checkGate(assetId: string): Promise<{ ok: true; signature: string | null }
    | { ok: false; error: string; code: number; signature: string | null }>;
}
```

- No `revoke`: revocation is publishing a FAIL report, so reconcile closes the attestation.
- The action names are Adii's own (`create` / `refresh` / `revoke` / `noop` / `unchanged`).
- **Mock adapter** (`simulated`): in-memory state per asset; checkGate returns `AttestationMissing`
  after a FAIL publish. Every result carries `mode`, so the UI renders the "Simulated" tag.
- **Real adapter** (`devnet`) wraps Adii's exports:
  - publish = `fetchReport` + `reconcile` with `createRpcChainClient` (publisher keypair from
    `loadKeypairFromEnv`).
  - getAttestation = `deriveWith` + RPC read + `decodeAttestationAccount` / `decodeAttestationData`
    (the same mapping as replay's devnet source).
  - checkGate = `requireVerifiedIx` (from `@inquest/cli`) + `configPda`, signed by the caller key and
    sent with `buildSignedTransaction`; a failure is mapped with `extractCustomErrorCode` +
    `gateErrorName`.
- Mode is chosen by `CHAIN_MODE=simulated|devnet` (default simulated); the API key, keypairs and
  RPC stay server-side.

## 8. Self-review against generic defaults, and what changed (v1)

| First draft | Why it read as templated | Revised to |
|---|---|---|
| Near-black page, single bright green "verified" accent | The acid-green-on-black trait | Light Fog page with one dark Felt case. Verdigris is a mineral green, not neon, and is always paired with a word and icon. |
| Hero headline "Trust, *verified*." with the accented word | Accent-one-word trait; marketing hero | No headline. The slab is the hero, and the marketplace name is the only branding. |
| Checks as a grid of rounded cards with icons and soft shadows | Identical-card trait | Plain text rows in one column, with the result echoed on the slab label. |
| "STEP 1 / STEP 2" eyebrows and 01/02/03 markers over each stage | Eyebrow and numbered-marker traits | Removed. The flow is carried by one button changing state on one screen. |
| Meta line "Grade 9.5 · Stormglass · 014/150" | Middle-dot meta trait | A two-row definition list on the label. |
| Monospace for every small label | Monospace-label trait | Mono only for codes: certificates, hashes, addresses, error names. |
| "Verify now →" | Arrow-button trait, vague verb | "Inspect card", which names what happens and carries through. |
| Fade-and-slide on each section | Scattered motion | One choreography per screen; everything else is static. |
| Space Grotesk for display | A reflex choice | Schibsted Grotesk, with Plex Mono for codes only. |
| Gradient wash behind the slabs | Gradient-wash trait | A flat Felt case. The only gradient is the foil inside the card art. |

### 8.1 Self-review of v2 ("Jamun and mint")

| Risk | Why | Decision |
|---|---|---|
| Dark page with one bright accent | Close to the acid-on-black trait | Jamun purple, not black; mint shares the stage with cream, bloom and chili, and is reserved for verified and the next action. |
| Gradient washes everywhere | Gradient-wash trait | Grain on the page; gradients only on the case glow, card art, foil and scanner trail. |
| A display face on everything | Reads as a poster, hurts video legibility | Shrikhand only for headings, card names, the verdict and the stamp; buttons, rows and panel headings stay in Schibsted. |
| Animation everywhere | Scattered motion | One moment per screen, each tied to a state change; the rest is still. |
| The block gets lost among chili details | The key moment must be unmistakable | The stamp is 60px Shrikhand on chili, the largest type on screen; "Not verified" steps down to 31px and the panel heading uses the body face. |

## 9. Open decisions for you

1. **"Checks appear one at a time as the API returns them."** `POST /packs/{id}/run` returns the
   whole report in one response; the pipeline is synchronous and takes milliseconds. My
   recommendation is to reveal the real results in order at a fixed cadence (about 350ms per check),
   and to say in the UI notes that the pacing is presentation only. The alternative, a streaming run
   endpoint in evidence-api, would be cosmetic too and adds API surface.
2. The real adapter needs Adii's devnet deploy (README still says "not deployed yet"), `init_config`
   with `max_tier >= 3` and `required_bitmap = 127`, the SAS credential and schema created, and
   publisher and caller keypairs.
