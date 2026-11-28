# INQUEST demo frontend: design plan

Audience: judges watching a 3-minute video. One message: **a verified card can be bought; a forged
slab is blocked by a Solana program.** Everything that doesn't serve that is quiet.

Invented world (no real IP): the marketplace is **Tidemark**, which also keeps the fractional share
register. Cards are from the **Stormglass Genesis** set, graded by **Vaultline Grading**, held at
**Halden Vault Co.** Cards: **Cindermaw** (holographic, 1st edition, grade 9.5, for sale) and
**Pebblewhisk** (ordinary, grade 8.5). All of it matches the backend fixtures.

## 1. Palette

| Name | Hex | Role |
|---|---|---|
| Fog | `#EEF1F3` | Page surface. Cool and pale, like a grading lab's light table. |
| Slate ink | `#16202A` | Text, headings, the primary button. |
| Steel | `#566573` | Secondary text and rules. 5.0:1 on Fog. |
| Felt | `#1E2A33` | The display case behind the slabs. The one dark area on the page. |
| Verdigris | `#12715B` | Verified: checks passed, the Solana stamp, purchase allowed. 5.0:1 on Fog. |
| Stamp red | `#B42318` | Blocked: the failed check, revoked stamp, purchase blocked. 6.2:1 on Fog. |

- No gradients in the UI. The only iridescence is the holographic foil inside the card art.
- Verified and blocked always pair the colour with a word and an icon: a check mark for verified, a
  barred circle for blocked.

## 2. Typography

- **Schibsted Grotesk** (variable, via `next/font`) for everything readable: headings, body,
  buttons, the slab label. It's a sturdy grotesk with some character and not a default. Weights 400,
  600 and 800.
- **IBM Plex Mono** only for real codes: certificate numbers, hashes, Solana addresses, transaction
  signatures and gate error names (`AttestationMissing`). Never for labels.
- Scale (ratio 1.25 from 16px): 13 / 16 / 20 / 25 / 31 / 39 / 49. 49 is used once per screen at most
  (the verdict). Body text is 16/1.5, with lines capped at 68ch.
- Tabular figures for NAV, prices and share counts.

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

## 5. Screens

### 5.1 Collection (`/`)

```
+------------------------------------------------------------------+
| Tidemark                         Checked by INQUEST   Reset demo |
+------------------------------------------------------------------+
| Graded cards                                                     |
| +================== Felt case ==================================+ |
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

- The case is the one dark band; the slabs sit on it at physical proportions.
- Listing details are plain typographic lines under each slab, not cards in boxes.
- **Motion moment:** the Cindermaw foil follows the pointer (tilt and light). It responds to the
  user and nothing else moves. With reduced motion, the foil is static at a fixed angle.

### 5.2 Card (`/card/INQ-CL-2026-0001`): inspect, stamp, buy, forgery

One screen, so the video shows the same slab and the same Buy button before and after the forgery.

```
+------------------------------------------------------------------+
| Tidemark  < Collection                               Reset demo  |
+---------------------------------------+--------------------------+
|                                       | Cindermaw, holographic   |
|  +================ Felt =========+    | 400 shares, $120.00 each |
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

**Verdict.** "Verified" at 49px in Verdigris, with the NAV and per-share NAV beside it.

**Stamp.** On PASS, publish runs. A round seal reading "Verified on Solana, tier 3" presses onto the
label (a scale from 1.08 to 1 with a short settle). Under the seal: the attestation address and an
Explorer link (`cluster=devnet`). In mock mode, the link is replaced by a "Simulated" tag and the
text "No transaction sent".

**Buy.** "Buy share" calls checkGate. If allowed: "Purchase allowed by Solana" with the transaction
link (or "Simulated").

**Forgery.** The presenter picks "Forged slab" and presses the same "Inspect card".
- The C03 row turns Stamp red: "Certificate doesn't match the vault receipt."
- On the slab label the certificate number gets a strike, with a note beneath it: "Grading
  certificate says VLG-48213970. Vault receipt says VLG-48213907."
- Publish runs with the FAIL report, which revokes. The seal lifts off and is replaced by an outlined
  "Revoked" mark.
- The same "Buy share" button now returns: **"Purchase blocked by Solana"**, then the error name
  `AttestationMissing` (6000), "require_verified refused this asset", and the gate program address.
  The Buy panel border and icon turn Stamp red. This is the strongest moment in the video.

**Motion moment:** the scan, then verdict, then stamp, as one choreographed sequence of about 3
seconds. The forgery replays the same choreography with the other ending: the seal lifts instead of
pressing. With reduced motion, rows appear immediately, there's no scan line, and the seal appears or
disappears without scaling; the text is identical.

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
- **Motion moment:** the proof path builds upward one hash per step, ending at the root, which then
  locks against the on-chain root. With reduced motion, the full path is shown at once.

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

- An SVG object, about 3:5, with a clear acrylic case. The edges are two thin highlight lines and a
  1px inner bevel, with no drop shadow. It reads as acrylic because of the highlights, not a blur.
- **Label band** (top 22%): "Vaultline Grading", the grade large (Schibsted 800, 39px), card name,
  set and number as a two-row definition list, the certificate number in Plex Mono, and an invented
  barcode made of fixed bars derived from the certificate number.
- **Card art** (original SVG, built in code):
  - Cindermaw: an ember drake built from overlapping angular plates, warm reds on a dark field, with
    a holographic foil layer (a conic gradient masked to the plates).
  - Pebblewhisk: a round, stone-furred creature in muted greys and moss, no foil.
- **Seal:** circular, Verdigris ring, set on the label's right edge so it overlaps the label and the
  case like a real sticker.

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
- Mode is chosen by `INQUEST_CHAIN=simulated|devnet` (default simulated); the API key, keypairs and
  RPC stay server-side.

## 8. Self-review against generic defaults, and what changed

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

## 9. Open decisions for you

1. **"Checks appear one at a time as the API returns them."** `POST /packs/{id}/run` returns the
   whole report in one response; the pipeline is synchronous and takes milliseconds. My
   recommendation is to reveal the real results in order at a fixed cadence (about 350ms per check),
   and to say in the UI notes that the pacing is presentation only. The alternative, a streaming run
   endpoint in evidence-api, would be cosmetic too and adds API surface.
2. The real adapter needs Adii's devnet deploy (README still says "not deployed yet"), `init_config`
   with `max_tier >= 3` and `required_bitmap = 127`, the SAS credential and schema created, and
   publisher and caller keypairs.
