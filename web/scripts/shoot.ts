// Drive the main demo flow headless through the real UI, assert each step, and take screenshots.
//   pnpm --filter @inquest/web shoot <outDir> [baseUrl]
// Needs the evidence API and the web server running (README quickstart; simulated mode is fine).
// Flow: Home → Console uploads samples/cindermaw-clean.zip → Publish → Tidemark Buy allowed →
// Auditor proof walk + replay → Console uploads cindermaw-forged-slab.zip → Publish (stamp revoked)
// → Tidemark Buy blocked → Demo view, Buy blocked in its partner pane. Exits non-zero on the first step that doesn't happen.
// The screenshots in docs/images/ are copied from this script's 1440 output.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";

const out = process.argv[2];
const base = process.argv[3] ?? "http://localhost:3100";
if (!out) throw new Error("usage: shoot <outDir> [baseUrl]");
mkdirSync(out, { recursive: true });

const ASSET = "INQ-CL-2026-0001";
const samples = resolve(fileURLToPath(import.meta.url), "../../../samples");
const T = { timeout: 60_000 };

async function step(name: string, fn: () => Promise<void>) {
  process.stdout.write(`  ${name} … `);
  await fn();
  console.log("ok");
}

async function upload(page: Page, zip: string) {
  await page.goto(`${base}/console`, { waitUntil: "networkidle", timeout: 120_000 });
  const opener = page.getByRole("button", { name: /^Inspect (a|another) pack$/ }).first();
  await opener.click();
  await page.locator('dialog input[type="file"]').setInputFiles(join(samples, zip));
  await page.getByRole("button", { name: "Publish to Solana" }).and(page.locator(":enabled")).waitFor(T);
}

async function buy(page: Page) {
  await page.goto(`${base}/market/${ASSET}`, { waitUntil: "networkidle", timeout: 120_000 });
  await page.getByRole("button", { name: /^Buy share$/ }).click();
}

async function run(page: Page, tag: string, full: boolean) {
  const shot = (name: string) => page.screenshot({ path: join(out, `${tag}-${name}.png`), fullPage: full });
  await page.request.post(`${base}/api/reset`);

  await step("home", async () => {
    await page.goto(base, { waitUntil: "networkidle", timeout: 120_000 });
    await shot("1-home");
  });
  await step("clean pack: inspect", async () => {
    await upload(page, "cindermaw-clean.zip");
    await page.getByText(/^Verified$/).first().waitFor(T);
  });
  await step("clean pack: publish", async () => {
    await page.getByRole("button", { name: "Publish to Solana" }).click();
    await page.getByText(/Stamp (created|refreshed) on Solana|Stamp already current/).waitFor(T);
    await page.waitForTimeout(800);
    await shot("2-console-verified");
  });
  await step("clean pack: buy allowed", async () => {
    await buy(page);
    await page.getByText("Purchase allowed by Solana").waitFor(T);
    await page.waitForTimeout(500);
    await shot("3-market-allowed");
  });
  await step("auditor: proof and replay", async () => {
    await page.goto(`${base}/audit/${ASSET}`, { waitUntil: "networkidle", timeout: 120_000 });
    await page.getByRole("button", { name: "Check a record" }).click();
    await page.getByText("Matches the evidence root on Solana").waitFor(T);
    await page.getByRole("button", { name: "Replay pack" }).click();
    await page.getByText(/^All \d+ fields match$/).waitFor(T);
    await page.waitForTimeout(500);
    await shot("4-auditor");
  });
  await step("forged pack: inspect", async () => {
    await upload(page, "cindermaw-forged-slab.zip");
    await page.getByText(/^Not verified$/).first().waitFor(T);
  });
  await step("forged pack: publish revokes", async () => {
    await page.getByRole("button", { name: "Publish to Solana" }).click();
    await page.getByText(/Stamp revoked/).waitFor(T);
    await page.waitForTimeout(800);
    await shot("5-console-revoked");
  });
  await step("forged pack: buy blocked", async () => {
    await buy(page);
    await page.getByText(/refused it with/).waitFor(T);
    await page.waitForTimeout(500);
    await shot("6-market-blocked");
  });
  await step("demo view: buy blocked in the partner pane", async () => {
    // Both panes poll the stamp, so the network may never go idle here: wait for the button instead.
    await page.goto(`${base}/demo`, { waitUntil: "load", timeout: 120_000 });
    const market = page.frameLocator('iframe[title="Tidemark marketplace"]');
    await market.getByRole("button", { name: /^Buy share$/ }).click(T);
    await market.getByText(/refused it with/).waitFor(T);
    await page.waitForTimeout(1200);
    await shot("7-demo-blocked");
  });
}

const browser = await chromium.launch();
let failed = false;
try {
  for (const [tag, width, height, full] of [
    ["1440", 1440, 960, false],
    ["390", 390, 844, true],
  ] as const) {
    console.log(`viewport ${tag}`);
    const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce", deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.error(`[${tag}] page error:`, e.message));
    try {
      await run(page, tag, full);
    } catch (e) {
      failed = true;
      console.log("FAILED");
      console.error(e);
      await page.screenshot({ path: join(out, `${tag}-failure.png`), fullPage: true });
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 0) console.error(`[${tag}] horizontal overflow: ${overflow}px`);
    await ctx.close();
  }
} finally {
  await browser.close();
}
console.log(`screenshots in ${out}`);
if (failed) process.exit(1);
