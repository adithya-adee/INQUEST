# INQUEST demo frontend: design plan

Audience: judges watching a 3-minute video. One message: **INQUEST checks the evidence behind an
asset and stamps the result on Solana; any app that calls `require_verified` refuses assets without
a valid stamp.** In the video: a verified card can be bought on a partner marketplace; after the issuer
uploads a forged pack, the same purchase is blocked by a Solana program. It should feel **fun, magical
and collectible** while saying it.

**v3 (current): a verification layer, not a marketplace.** v1 and v2 put everything inside one card
marketplace, so INQUEST read as the shop. v3 separates the three users into labelled spaces and makes
the marketplace a clearly third-party demo app that merely integrates INQUEST. The look ("Jamun and
mint", night market) is unchanged. See section 0 and DESIGN_NOTES.md.

Invented world (no real IP): the partner marketplace is **Tidemark**, which also keeps the fractional
share register. Cards are from the **Stormglass Genesis** set, graded by **Vaultline Grading**, held at
**Halden Vault Co.** Cards: **Cindermaw** (holographic, 1st edition, grade 9.5, for sale) and
**Pebblewhisk** (ordinary, grade 8.5). The property is survey **MND/112/4B** in Mumbai. All of it
matches the backend fixtures.

**Direction (v2, kept): "Jamun and mint".** A night-market collectors' vault: a rich jamun-purple
world (jamun is the deep purple Indian blackberry) where the cards glow, fresh mint means verified and
marks the next action, and chili means blocked. It replaced v1's pale "grading lab" look (fog, slate
and verdigris), which read as too plain and serious for a demo. Two variations were built on the card
screen ("Midnight vault", darker with Syne; "Night market", brighter with Shrikhand); Night market was
chosen. See DESIGN_NOTES.md.

## 0. Product framing and information architecture (v3)

INQUEST is like a certificate authority for real-world assets. An **issuer** submits an asset's
evidence pack; INQUEST checks it and puts a time-limited stamp (a SAS attestation) on Solana; **other
apps** call `require_verified` and automatically refuse assets without a valid stamp; **auditors** can
check any record against the stamp and replay the whole verification.

| User | Space | Does | Never does |
|---|---|---|---|
| Issuer (tokenization platform, asset owner; pays) | **INQUEST Console** `/console` | Uploads a pack (zip) or picks a sample, watches the inspection, reads the report, presses **Publish to Solana** | Buy anything |
| Integrating app (marketplace, lender) | **Partner marketplace** `/market` (Tidemark, a demo app) | Reads the stamp, calls `require_verified` on Buy | Upload or inspect anything |
| Auditor (investor, lender, regulator) | **Auditor** `/audit` | Checks a record's Merkle proof against the on-chain root; replays the pack | Change anything |

### 0.1 Sitemap

```
/                          Home: one sentence, three doors (Console, Marketplace, Auditor), Demo view link
/console                   INQUEST Console: intake (drop zone, samples), inspection, report, publish
/console?asset=<id>        same, with that asset's latest pack in view (deep link from the asset list)
/market                    Tidemark (partner demo app): listings with "Verified by INQUEST" badges
/market/<assetId>          a listing: slab or plot, badge, Buy share / Buy unit, "How this app uses INQUEST"
/audit                     Auditor: the assets that have an inspected pack this session
/audit/<assetId>           proof walk and replay for that asset's latest pack (the existing screen)
/demo                      Demo view: Console and marketplace side by side (video aid)
/api/samples/<name>.zip    sample download (allow-listed names from samples/, never a path)

Old routes redirect: /card/<id> -> /market/<id>, /card/<id>/audit -> /audit/<id>,
/property/<id> -> /market/<id>.
```

### 0.2 Chrome: whose app am I in?

- **INQUEST pages** (Home, Console, Auditor) share one header: the INQUEST wordmark, three nav links
  (Console, Marketplace, Auditor), the Simulated tag when simulated, and **Reset demo**.
- **Tidemark pages** have their own header (the Tidemark wordmark, no INQUEST nav, no Reset demo) and,
  above it, a full-width cream **partner bar** in the body face: "Tidemark is a demo marketplace built by
  a third party. It doesn't check documents itself: before every sale it asks INQUEST's Solana program."
  with a link "Back to INQUEST". The bar is how a judge tells the two apps apart in a split second; it
  never scrolls away on the listing page.
- Inside the Demo view each pane keeps its own chrome, compacted (`?embed=1`: no nav row, no footer).

### 0.3 Data flow between spaces

- One server process holds the simulated chain and the "latest pack per asset" map (as today), so the
  Console, marketplace and auditor see the same state.
- **Inspect no longer publishes.** The Console runs upload + run, shows the report, and publishing is an
  explicit button. A PASS creates or refreshes the stamp; a FAIL revokes it (the publisher's reconcile
  decides; the UI shows its action name).
- The marketplace reads the stamp from the chain on load and refreshes when the Console publishes:
  a same-origin `BroadcastChannel("inquest")` message `{type: "published", assetId}` (instant inside the
  Demo view), plus a 5 s poll of `/api/attestation/<id>` while the tab is visible, as a fallback.
- Unknown asset IDs are fine in the Console: the report shows as usual with a document-stack visual
  instead of a slab. They appear in the Console's asset list but not in the marketplace, which lists
  only its own catalogue.

## 1. Palette

| Name | Token | Hex | Role |
|---|---|---|---|
| Jamun night | `--bg` | `#341443` | Page. Fine grain on top. |
| Jamun | `--surface` / `--case` | `#45195A` / `#55236C` | Panels; the display case (stars, bloom rim, mint glow behind the slab). |
| Jamun bloom | `--bloom` | `#B07ACB` | Borders, rims, foil tints, focus-adjacent accents. Never body text. |
| Soft cream | `--text` | `#FBF4FF` | Text. Also the slab label stock (`--paper`) and the partner bar. |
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
| ink on label paper (and on the partner bar); bloom-dark (`#6E3488`) on label | 17.04; 7.76 |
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
  the slab grade, the partner bar.
- **IBM Plex Mono** only for real codes: certificate and survey numbers, hashes, addresses, signatures,
  gate error names, file fingerprints, and the one `require_verified` call in the marketplace note.
- Scale (1.25 from 16px): 13 / 16 / 20 / 25 / 31 / 39 / 49, plus 60px used once: the blocked stamp.
- All fonts load from Fontsource packages via `next/font/local`; nothing is fetched at runtime.

## 3. Grid and alignment

- 12 columns, max width 1200px, 24px gutters. 16px side gutters below 640px.
- Console: the inspection uses the full 12 columns: case 4, checks and verdict 5, On Solana 3. In a
  narrower container (a 712px Demo-view pane) case and checks share a row and On Solana runs full
  width under them; one column under 560px. Intake lives in the "Inspect a pack" dialog.
- Listing (marketplace): slab 7 columns, buy column 5. At 390px they stack: slab first.
- Everything is left-aligned on one baseline per column. Nothing is centred except the slab inside its
  case and the Home sentence.

## 4. Principles

1. **Say whose app this is.** INQUEST pages carry INQUEST chrome; Tidemark carries its own and the
   partner bar. A judge must never wonder whether INQUEST is the shop.
2. **The object is the hero.** On the listing it's the slab; in the Console it's the report about it.
   No marketing headline anywhere except Home's one sentence.
3. **Evidence shows up on the object.** A check's result and a forgery's mismatch appear on the slab
   label, not in a detached table.
4. **One button name per action, start to finish.** "Inspect a pack", "Publish to Solana", "Buy share",
   "Check a record", "Replay pack", "Reset demo".
5. **Say who decided.** "Blocked by Solana", with the program and error name, never just "Error".
6. **Simulated is labelled where it happens.** Every mocked on-chain step carries a "Simulated" tag
   next to it, not a footnote.
7. **Delight carries meaning.** Every flourish marks a state change: mint lights for passing checks,
   sparkles for the stamp, a token for an owned share, a peel for revocation, a slam for the block.
8. **The next action is mint.** One mint button per space at a time: Console: Inspect a pack, then
   Publish to Solana; marketplace: Buy share.

## 5. Screens (v3)

### 5.1 Home (`/`)

```
+--------------------------------------------------------------------------------------+
| INQUEST          Console   Marketplace   Auditor                  [Simulated] Reset demo |
+--------------------------------------------------------------------------------------+
|                                                                                      |
|   INQUEST checks the evidence behind a real-world asset and stamps the result on     |
|   Solana, so any app can refuse assets that aren't verified.          (Shrikhand 39) |
|                                                                                      |
|   +-------------------------+  +-------------------------+  +-------------------------+ |
|   | For issuers             |  | For apps                |  | For auditors            | |
|   | INQUEST Console         |  | Partner marketplace     |  | Auditor                 | |
|   | Upload an asset's       |  | See an app that calls   |  | Check any record        | |
|   | evidence pack, read the |  | require_verified before |  | against the stamp on    | |
|   | report, publish the     |  | every sale. Demo app    |  | Solana and replay the   | |
|   | stamp to Solana.        |  | built by a third party. |  | whole verification.     | |
|   | [Open the Console]      |  |  Open Tidemark          |  |  Open the Auditor       | |
|   +-------------------------+  +-------------------------+  +-------------------------+ |
|                                                                                      |
|   [slab]  A stamp lasts 90 days from the evidence date. Apps check it on every purchase; a failed pack      |
|           revokes it at once.                                     Demo view: side by side |
+--------------------------------------------------------------------------------------+
```

- The three doors are not a sequence, so no numbers. They differ in content, not decoration: each has
  a small original glyph (a document stack, a storefront awning, a magnifier over a hash chain) drawn in
  bloom line art, not three identical icon cards. Only the Console door's button is mint (it's where the
  demo starts); the other two are text buttons.
- A small Cindermaw slab with its seal sits under the doors, so the collectible feel survives on Home.
- **Motion moment:** the seal presses onto that small slab once on load (reduced motion: already on).

### 5.2 INQUEST Console (`/console`)

Choosing a pack happens in a dialog; the page itself is only the inspection, so the checks, the
verdict and **Publish to Solana** are in view without scrolling at 1440×900 and in a 712px Demo-view
pane.

```
+--------------------------------------------------------------------------------------+
| INQUEST          Console   Marketplace   Auditor                  [Simulated] Reset demo |
+--------------------------------------------------------------------------------------+
| Console                                                                              |
| +------------------------------------------------------------+                       |
| | No pack inspected yet.                                     |   (empty state)       |
| | Choose an evidence pack: drop a zip or use a sample. The   |                       |
| | report appears here, then you decide whether to publish.   |                       |
| | [Inspect a pack]   (mint)                                  |                       |
| +------------------------------------------------------------+                       |
+--------------------------------------------------------------------------------------+
| Cindermaw  INQ-CL-2026-0001 from cindermaw-clean.zip        [Inspect another pack]   |
| +====== case ======+  Checks                     | On Solana                          |
| |  +------------+  |  (ok) Files arrived intact  | Publishing this PASS creates the   |
| |  | label  [S] |  |  (ok) Owner matches         | stamp on Solana.                   |
| |  |   art      |  |  (x)  Certificate matches   | Not published yet.                 |
| |  +------------+  |  ...                        | [Publish to Solana]  (mint)        |
| +==================+  Verified  NAV  per share  tier                                  |
+--------------------------------------------------------------------------------------+
| Assets on Solana  (below the fold is fine)                                           |
+--------------------------------------------------------------------------------------+

Dialog "Inspect a pack" (over the page, page scroll locked):
+---------------------------------------------------------+
| Inspect a pack                                   Close  |
| Drop a zip or use a sample. The inspection starts as    |
| soon as you choose.                                     |
| +-----------------------------------------------------+ |
| |  Drop a pack (.zip) here, or choose a file          | |
| +-----------------------------------------------------+ |
| (chili error line, if any; the dialog stays open)       |
| Use a sample                                            |
|  Cindermaw                                              |
|   As listed / 7 documents from the seller  Use Download |
|   ... (grouped by asset; the list scrolls in the dialog)|
+---------------------------------------------------------+
```

- **Empty state.** Before any pack, the main area is one calm panel: a sentence, what happens next,
  and the mint **Inspect a pack** button. The dialog does not open by itself: in the Demo view the
  first frame should be the two apps, and opening the dialog is the narrated first action.
- **Inspect a pack (dialog).** A native modal `<dialog>` (`aria-modal`, labelled by its title):
  focus moves to the drop zone, Tab wraps inside, Esc, the Close button and a click on the backdrop
  close it, focus returns to the button that opened it, and the page behind does not scroll. No
  open/close animation: chrome stays still ("nothing else moves"), which also covers reduced motion.
- **Choosing is the intent.** Dropping or picking a valid zip, or pressing a sample's **Use**, closes
  the dialog and starts the inspection at once; there is no second button. The drop zone keeps its
  states (idle, drag-over with a mint rim, error) and the client pre-check copy (§5.7). A pre-check
  error keeps the dialog open with the chili line under the drop zone. A server error (bad zip,
  invalid manifest, API down) reopens the dialog with the same line, so the fix happens where the
  file is chosen. **Download** on a sample row fetches the real `.zip` and leaves the dialog open.
- **Inspection (main).** A head row: the asset name (Shrikhand), its ID and the pack's file name, and
  on the right **Inspect another pack** (plain; it reopens the dialog). While uploading, the head says
  "Uploading cindermaw-clean.zip… 42%" over a real byte-progress bar, then "Reading documents…".
  Below, one row of three columns at full width: the case (slab, plot or document stack), the checks
  with the verdict and NAV under them, and **On Solana**. The On Solana panel is there from the start
  ("Waiting for the checks." with Publish disabled), so nothing jumps when the verdict lands. In
  narrower containers (the Demo-view pane, tablets) the case and checks stay side by side and On
  Solana runs full width under them, text beside the button; under 560px everything stacks. The
  columns follow the container (`@container`), not the viewport, because the Demo view is an iframe.
- **Publish.** A panel "On Solana" says what publishing will do for *this* report ("Publishing this
  PASS creates the stamp" / "...refreshes the stamp" / "Publishing this FAIL revokes the current
  stamp" / "...nothing to revoke"). **Publish to Solana** becomes the mint button once the report is
  in. The result line uses the reconcile action: Stamp created / refreshed / revoked / unchanged /
  nothing to revoke, with the attestation address and transaction links (Explorer, custom cluster on
  localnet), or the Simulated tag. With `PUBLISH_MODE=enclave` the line adds "signed by the enclave".
- **Assets on Solana (bottom).** One quiet table: every catalogue asset plus any uploaded asset this
  session; stamp status read from the chain (Verified with tier, Revoked, None), expiry, latest pack
  and a View link (`/console?asset=<id>`). This is the "asset view".
- **Motion moment:** the scanner and row reveal during inspection (as today); the seal stamps onto the
  slab when Publish creates the stamp, and peels off when it revokes. Nothing else moves.

### 5.3 Partner marketplace (`/market`, `/market/<assetId>`)

```
+--------------------------------------------------------------------------------------+
| Tidemark is a demo marketplace built by a third party. It doesn't check documents     |  cream
| itself: before every sale it asks INQUEST's Solana program.        Back to INQUEST   |  partner bar
+--------------------------------------------------------------------------------------+
| Tidemark                                                       Graded cards  Property |
+--------------------------------------------------------------------------------------+
| (listing page)                                                                       |
|  +================ case ==================+   Cindermaw, holographic                 |
|  |   +--------------------------+         |   400 shares, $120.00 each               |
|  |   | VAULTLINE label     [S]  |         |                                          |
|  |   |   card art               |         |   (seal) Verified by INQUEST, tier 3     |
|  |   +--------------------------+         |   Stamp read from Solana; expires 12-28  |
|  +========================================+                                          |
|                                               [Buy share]                            |
|                                               Purchase allowed by Solana   Tx ...    |
|                                               -- or --                               |
|                                               ##### BLOCKED BY SOLANA #####  (60px)  |
|                                               AttestationMissing (6000)              |
|                                               This card's verification was revoked.  |
|                                                                                      |
|  How this app uses INQUEST                                                           |
|  Before a sale, Tidemark's checkout adds one instruction:                            |
|    require_verified("INQ-CL-2026-0001")                       (Plex Mono)            |
|  If the asset has no valid, passing INQUEST stamp, Solana rejects the transaction.   |
+--------------------------------------------------------------------------------------+
```

- `/market` is today's collection screen (the case, the fanned slabs, the pointer-following foil),
  re-labelled as Tidemark's listings, with each listing's badge read from the chain: "Verified by
  INQUEST" (mint seal), "Verification revoked" (the revoked mark), or "Not verified". The property
  is the last listing ("Also on Tidemark: a property in Mumbai").
- The listing has **no inspect, upload or pack controls**: only the badge, the listing facts and
  **Buy share** (or **Buy unit** for the property). Buy calls `require_verified` exactly as now; the
  allowed and blocked moments are unchanged, including the 60px chili stamp.
- **How this app uses INQUEST** is a small calm panel at the bottom: one sentence, the one call in
  mono, one sentence about the rejection. No code dump.
- The badge updates live when the Console publishes (section 0.3): the seal peels off the slab in the
  marketplace pane in the same second the issuer revokes.
- **Motion moment:** the blocked stamp slam (unchanged). The badge peel is the second, smaller one,
  only when the state changes while the page is open.

### 5.4 Auditor (`/audit`, `/audit/<assetId>`)

The existing auditor screen (proof walk and replay, section 5.3 of v2 below), moved. `/audit` is a
short list of assets that have an inspected pack this session ("Inspect a pack in the Console first"
when empty). The header back link goes to `/audit`. Copy says "this asset's latest pack" instead of
"this card".

### 5.5 Demo view (`/demo`)

```
+------------------------------------------- 1440 -------------------------------------------+
| INQUEST demo view: the issuer's Console and a partner app, side by side.   [Sim] Reset demo |
+---------------------------------------------+----------------------------------------------+
| Issuer: INQUEST Console                     | Partner app: Tidemark                        |
| +-----------------------------------------+ | +------------------------------------------+ |
| | (console?embed=1, one-column layout)    | | | partner bar                              | |
| | drop zone / samples                     | | | Cindermaw listing (embed=1)              | |
| | report, Publish to Solana               | | | badge, Buy share, blocked stamp          | |
| +-----------------------------------------+ | +------------------------------------------+ |
+---------------------------------------------+----------------------------------------------+
```

- Two same-origin iframes (`/console?embed=1&asset=INQ-CL-2026-0001` and
  `/market/INQ-CL-2026-0001?embed=1`), each 712px wide at 1440px and full viewport height. Iframes keep
  the two apps genuinely separate (own chrome, own scroll, own state in the browser) while sharing the
  server, which is exactly the real-world relationship. The pane captions say who each side is.
- Below 1100px the panes stack (Console first), each at full width and 90vh.
- `?embed=1` hides the INQUEST nav row and footers, and tightens the vertical rhythm so the report and
  the Publish button, and the slab and the Buy button, fit in 900px without scrolling.

### 5.6 Reset demo

Unchanged behaviour, now in the INQUEST header and the Demo view header only (a third-party app has no
such button). Simulated: clears the simulated chain and the session's packs. Chain mode: republishes
the clean pack for each asset inspected this session.

### 5.7 Copy for intake errors

The unzip route returns a code and a sentence; the drop zone shows the sentence. All in the interface's
voice, saying what's wrong and how to fix it:

| Case | Message |
|---|---|
| Not a zip / corrupt | "That file isn't a zip we can open. Zip the pack's manifest.json and PDFs and try again." |
| Upload over 20 MB | "That zip is 31.4 MB. Packs can be up to 20 MB." |
| Path traversal, absolute path, drive letter | "The zip contains a path that leaves the pack (`../title.pdf`). Zip the files themselves, not a folder above them." |
| Symlink | "The zip contains a link (`title.pdf`). Add the real file instead." |
| Entry in a folder | "Put manifest.json and the PDFs at the top of the zip, not inside a folder (`pack/manifest.json`)." |
| Other file types | "Only manifest.json and PDF files can be in a pack (found `notes.txt`)." |
| More than 20 entries | "That zip has 34 files. A pack has manifest.json and at most 19 PDFs." |
| A file over 10 MB | "`appraisal.pdf` is 12.0 MB. Each file can be up to 10 MB." |
| Over 20 MB unzipped / bomb | "That zip unpacks to more than 20 MB. Packs can be up to 20 MB unzipped." |
| No manifest.json | "The zip has no manifest.json. Add it at the top level next to the PDFs." |
| API rejects the manifest | the evidence API's own message, prefixed "The manifest isn't valid:" |

## 6. The card slab

- About 3:5, with a clear acrylic case over the jamun case: two highlight lines, a 1px bevel with a
  faint mint inner rim, and one soft drop shadow so it floats on the case.
- **Label band** (top 22%): "Vaultline Grading", the grade large (Schibsted 900), the card name in Shrikhand,
  set and number as a two-row definition list, the certificate number in Plex Mono, and an invented
  barcode made of fixed bars derived from the certificate number.
- **Card art** (original SVG, built in code):
  - Cindermaw: an ember drake of jewel-toned plates (ruby body, sapphire and emerald wings, amethyst
    back wing, topaz belly, gold crest) under a starry jamun sky with a lava river, plus a holographic
    foil clipped to the plates (subtle on the listing, strong on the listings grid).
  - Pebblewhisk: a round, stone-furred creature in pastel slate and mint moss, with blush cheeks,
    shiny eyes and a pink mushroom; no foil.
- **Seal:** circular mint sticker with jamun-night lettering and a soft mint glow, set across the
  label/card boundary on the right like a real sticker; it names the network (SIMULATED, LOCALNET,
  DEVNET). Revoked: a dashed chili ring on cream.
- **Document stack** (Console, unknown assets): a fanned stack of cream sheets, one per manifest file,
  with the file name and the first 8 hex of its fingerprint; a sheet that fails C01 gets a chili edge.

## 7. Chain interface (server only, in `web/`)

```ts
interface ChainAdapter {
  mode: "simulated" | "chain";
  network: "simulated" | "localnet" | "devnet";
  publish(packId: string): Promise<{ action: "create" | "refresh" | "revoke" | "noop" | "unchanged";
    attestation: string; signatures: string[] }>;
  getAttestation(assetId: string): Promise<AttestationView | null>;
  checkGate(assetId: string): Promise<{ ok: true; signature: string | null }
    | { ok: false; error: string; code: number; signature: string | null }>;
  reset(): Promise<void>;
}
```

- No `revoke`: revocation is publishing a FAIL report, so reconcile closes the attestation.
- `CHAIN_MODE=simulated|chain`; `RPC_URL` decides localnet or devnet; `PUBLISH_MODE=direct|enclave`;
  `INQUEST_ENV_FILE` reads `pnpm local:up`'s settings. Keys, tokens and RPC stay server-side.
- **New in v3:** `POST /api/console/inspect` (multipart, one `.zip`, or JSON `{sample}`) unzips
  server-side with the limits in 5.7, forwards the files to the evidence API's `POST /packs` and `/run`,
  stores the pack as the asset's latest, and returns the report. `POST /api/publish {packId}` is
  unchanged but is now called only by the Console's button. `GET /api/samples/<name>.zip` serves
  allow-listed sample files.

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

### 8.2 Self-review of v3 (verification layer)

| First draft | Why it was wrong or templated | Revised to |
|---|---|---|
| Home as a hero with a tagline and three identical feature cards with icons | Marketing hero; identical-card trait | One plain sentence (the only headline in the app) and three doors that differ in glyph and content, with one mint button. |
| "Step 1 Upload, Step 2 Inspect, Step 3 Publish" across the Console | Numbered-marker trait; the steps are already the buttons | No markers. The mint button moves from Inspect a pack to Publish to Solana. |
| Marketplace with an "INQUEST" header and a "Powered by INQUEST" footer | Reads as INQUEST's own shop, the exact confusion v3 fixes | Tidemark's own header, no INQUEST nav, a cream partner bar on top saying it's a third-party demo, and the one-call note. |
| Auto-publish after inspect, as in v2 | Hides the issuer's decision; the stamp looks like a side effect | An explicit Publish to Solana button that says what it will do for this report. |
| Demo view as a re-implemented split screen | Two codebases for one screen, drift | Two iframes of the real pages with `?embed=1`; the video shows exactly what users see. |
| A dashboard of stat tiles in the Console ("3 assets, 2 verified, 1 revoked") | Stat-tile template; numbers nobody needs | One quiet table, "Assets on Solana", with the stamp status per asset. |
| Drop zone with a big cloud-upload icon and "Drag & drop files here" | Template copy and icon | A dashed bloom rectangle, "Drop a pack (.zip) here, or choose a file", and what a pack contains. |
| Intake dialog as an "Upload / Review / Confirm" wizard with a fade-and-scale entrance, opening by itself on load | Stepper template and decorative motion; an auto-opening dialog hides the two apps in the Demo view's first frame | One still dialog with the drop zone and the samples; choosing starts the inspection; it opens only from **Inspect a pack**. |

## 9. Open decisions for you

1. **Publishing unknown asset IDs from the Console.** Recommended: allowed. The Console is the issuer's
   tool and the stamp is just an attestation for that ID; the marketplace simply won't list it. In chain
   mode that creates a real attestation for an arbitrary (valid-format) ID.
2. **Demo view with iframes** (recommended, section 5.5) rather than a combined page.
3. **Old URLs redirect** to the new ones (recommended), so existing links and the README screenshots'
   paths keep working.
4. **Reset demo** stays INQUEST-only (header and Demo view); Tidemark has none.
5. **Inspect no longer auto-publishes** anywhere; the only way to change the stamp is the Console's
   Publish to Solana (and Reset demo).
