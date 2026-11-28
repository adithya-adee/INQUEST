// Drive the card flow and take screenshots for the build-verify loop.
//   pnpm --filter @inquest/web shoot <outDir> [screens] [baseUrl]   screens: card,collection,audit,property (default: all)
// Needs the web server and the evidence API running. Screenshots never go in the repo.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";

const out = process.argv[2];
const screens = new Set((process.argv[3] ?? "card,collection,audit,property").split(","));
const base = process.argv[4] ?? "http://localhost:3100";
if (!out) throw new Error("usage: shoot <outDir> [screens] [baseUrl]");
mkdirSync(out, { recursive: true });

const ASSET = "INQ-CL-2026-0001";

async function collection(page: Page, tag: string, full: boolean) {
  const shot = (name: string) => page.screenshot({ path: join(out, `${tag}-collection-${name}.png`), fullPage: full });
  await page.request.post(`${base}/api/reset`);
  await page.goto(base, { waitUntil: "networkidle" });
  await shot("1-listed");
  const slab = page.locator("figure").first();
  const box = await slab.boundingBox();
  if (box) await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.25);
  await page.waitForTimeout(300);
  await shot("2-foil");
}

async function audit(page: Page, tag: string, full: boolean, scenario = "clean") {
  const shot = (name: string) => page.screenshot({ path: join(out, `${tag}-audit-${scenario}-${name}.png`), fullPage: full });
  await page.request.post(`${base}/api/reset`);
  const inspected = (await (await page.request.post(`${base}/api/inspect`, { data: { assetId: ASSET, scenario } })).json()) as { packId: string };
  await page.request.post(`${base}/api/publish`, { data: { packId: inspected.packId } });
  await page.goto(`${base}/card/${ASSET}/audit`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Check a record" }).click();
  await page.waitForTimeout(700);
  await shot("1-building");
  await page.getByRole("status").filter({ hasText: /root/ }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
  await shot("2-locked");
  await page.getByRole("button", { name: "Replay pack" }).click();
  await page.getByText(/fields? (match|don't match)|Nothing to replay/).first().waitFor({ timeout: 60000 });
  await page.waitForTimeout(300);
  await shot("3-replayed");
}

async function property(page: Page, tag: string, full: boolean) {
  const shot = (name: string) => page.screenshot({ path: join(out, `${tag}-property-${name}.png`), fullPage: full });
  await page.request.post(`${base}/api/reset`);
  await page.goto(`${base}/property/INQ-IN-2026-0001`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Inspect property" }).click();
  await page.getByText(/Attestation (created|refreshed|already current)/).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Buy unit" }).click();
  await page.getByText("Purchase allowed by Solana").waitFor();
  await page.waitForTimeout(400);
  await shot("1-allowed");
  await page.getByLabel(/Tampered owner/).check();
  await page.getByRole("button", { name: "Inspect property" }).click();
  await page.getByText(/Attestation revoked/).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Buy unit" }).click();
  await page.getByText("Purchase blocked by Solana").waitFor();
  await page.waitForTimeout(400);
  await shot("2-blocked");
}

async function flow(page: Page, tag: string, full: boolean) {
  const shot = (name: string) => page.screenshot({ path: join(out, `${tag}-${name}.png`), fullPage: full });
  await page.request.post(`${base}/api/reset`);
  await page.goto(`${base}/card/${ASSET}`, { waitUntil: "networkidle" });
  await shot("1-idle");

  await page.getByRole("button", { name: "Inspect card" }).click();
  await page.waitForTimeout(1200);
  await shot("2-revealing");
  await page.getByText(/Attestation (created|refreshed|already current)/).waitFor({ timeout: 15000 });
  await page.waitForTimeout(700);
  await shot("3-verified");

  await page.getByRole("button", { name: "Buy share" }).click();
  await page.getByText("Purchase allowed by Solana").waitFor();
  await page.waitForTimeout(300);
  await shot("4-allowed");

  await page.getByLabel(/Forged slab/).check();
  await page.getByRole("button", { name: "Inspect card" }).click();
  await page.getByText(/Attestation revoked/).waitFor({ timeout: 15000 });
  await page.waitForTimeout(700);
  await shot("5-revoked");

  await page.getByRole("button", { name: "Buy share" }).click();
  await page.getByText("Purchase blocked by Solana").waitFor();
  await page.waitForTimeout(400);
  await shot("6-blocked");
}

const browser = await chromium.launch();
try {
  for (const [tag, width, height, motion, full] of [
    ["1440", 1440, 900, "no-preference", false],
    ["1440-full", 1440, 900, "no-preference", true],
    ["390", 390, 844, "no-preference", true],
    ["1440-reduced", 1440, 900, "reduce", false],
  ] as const) {
    const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion: motion, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.error(`[${tag}] page error:`, e.message));
    if (screens.has("collection")) await collection(page, tag, full);
    if (screens.has("card")) await flow(page, tag, full);
    if (screens.has("property")) await property(page, tag, full);
    if (screens.has("audit")) {
      await audit(page, tag, full);
      await audit(page, tag, full, "forged_slab");
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 0) console.error(`[${tag}] horizontal overflow: ${overflow}px`);
    await ctx.close();
  }
} finally {
  await browser.close();
}
console.log(`screenshots in ${out}`);
