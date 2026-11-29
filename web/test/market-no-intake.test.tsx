// Tidemark (the partner marketplace) is an integrating app: it reads INQUEST's stamp from Solana and
// calls require_verified before a sale. It never uploads or inspects evidence; only the issuer's
// Console does. This test pins that split, in two ways:
//
// 1. Rendered markup. The market pages are async server components, so each one is awaited and its
//    element tree rendered to HTML on the simulated chain (no network, no keys). The HTML must have
//    no file input, no drop zone and no Inspect / Upload / Use a sample controls.
// 2. Static import graph. Server rendering runs no effects, so a fetch to /api/console/* made from a
//    click handler or an effect would never show up in (1). Instead the test follows every local
//    import reachable from the market pages and asserts none of those modules is under
//    components/console/ or contains "/api/console".
//
// Each check runs on the Console page as well, as a positive control: it must find the drop zone,
// the file input and the /api/console call there (the intake sits in its "Inspect a pack" dialog),
// so the assertions can fail.
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CINDERMAW = "INQ-CL-2026-0001";
const PROPERTY = "INQ-IN-2026-0001";

// --- 1. rendered markup --------------------------------------------------------------------

/** Markup that only an intake screen has. */
const INTAKE: [string, RegExp][] = [
  ["a file input", /<input[^>]*type="file"/i],
  ["the drop zone", /Drop a pack/i],
  ["an Inspect control", /\binspect/i],
  ["an Upload control", /\bupload/i],
  ["Use a sample", /Use a sample/i],
  ["a sample download", /\/api\/samples\//],
];
const intakeIn = (html: string) => INTAKE.filter(([, re]) => re.test(html)).map(([what]) => what);

type Page = (props: never) => Promise<ReactElement>;
const render = async (page: Page, props: Record<string, unknown>) => renderToStaticMarkup(await page(props as never));
const search = (q: Record<string, string> = {}) => ({ searchParams: Promise.resolve(q) });

describe("partner marketplace pages render no intake controls", () => {
  beforeAll(() => {
    // The simulated chain: no RPC, no keys, nothing read from .env.local or a stack's env file.
    process.env.CHAIN_MODE = "simulated";
    delete process.env.PUBLISH_MODE;
    delete process.env.INQUEST_ENV_FILE;
  });

  it("/market lists the cards with no upload, drop zone or Inspect", async () => {
    const { default: MarketPage } = await import("@/app/market/page");
    for (const q of [{}, { embed: "1" }] as Record<string, string>[]) {
      const html = await render(MarketPage as Page, search(q));
      expect(html).toContain("View listing");
      expect(intakeIn(html)).toEqual([]);
    }
  });

  it.each([CINDERMAW, PROPERTY])("/market/%s shows Buy and no upload, drop zone or Inspect", async (assetId) => {
    const { default: ListingPage } = await import("@/app/market/[assetId]/page");
    for (const q of [{}, { embed: "1" }] as Record<string, string>[]) {
      const html = await render(ListingPage as Page, { params: Promise.resolve({ assetId }), ...search(q) });
      expect(html).toMatch(/Buy (share|unit)/);
      expect(intakeIn(html)).toEqual([]);
    }
  });

  it("control: the Console does render the drop zone, file input and samples", async () => {
    const { default: ConsolePage } = await import("@/app/console/page");
    const html = await render(ConsolePage as Page, search());
    expect(intakeIn(html)).toEqual(expect.arrayContaining(["a file input", "the drop zone", "an Inspect control", "Use a sample", "a sample download"]));
    // The intake is in the "Inspect a pack" dialog (closed until opened, but in the markup).
    const dialog = /<dialog[^>]*>([\s\S]*)<\/dialog>/.exec(html)?.[1] ?? "";
    expect(intakeIn(dialog)).toEqual(expect.arrayContaining(["a file input", "the drop zone", "Use a sample", "a sample download"]));
  });
});

// --- 2. static import graph ------------------------------------------------------------------

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g;
const EXT = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

/** A local import (relative or "@/") resolved to a source file under web/, or null for a package or CSS. */
function resolveLocal(spec: string, from: string): string | null {
  const base = spec.startsWith("@/") ? resolve(WEB, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!base || /\.css$/.test(base)) return null;
  for (const ext of EXT) {
    const p = base + ext;
    if (/\.tsx?$/.test(p) && existsSync(p)) return p;
  }
  throw new Error(`cannot resolve ${spec} from ${relative(WEB, from)}`);
}

/** Every local module reachable from the entry files, as paths relative to web/, with its source. */
function graph(entries: string[]): Map<string, string> {
  const seen = new Map<string, string>();
  const todo = entries.map((e) => resolve(WEB, e));
  while (todo.length) {
    const file = todo.pop()!;
    const rel = relative(WEB, file).split(sep).join("/");
    if (seen.has(rel)) continue;
    const src = readFileSync(file, "utf8");
    seen.set(rel, src);
    for (const m of src.matchAll(IMPORT)) {
      const next = resolveLocal(m[1]!, file);
      if (next) todo.push(next);
    }
  }
  return seen;
}

/** What makes a module graph an intake: Console components, or a call to the Console's API. */
function intakeModules(g: Map<string, string>): string[] {
  return [...g].filter(([rel, src]) => rel.startsWith("components/console/") || src.includes("/api/console")).map(([rel]) => rel);
}

describe("partner marketplace modules never reach the Console's intake", () => {
  const MARKET = ["app/market/page.tsx", "app/market/[assetId]/page.tsx"];

  it("the market pages import no components/console/** and never call /api/console", () => {
    const g = graph(MARKET);
    expect(g.has("components/market/ListingScreen.tsx")).toBe(true); // the walk did follow the imports
    expect(intakeModules(g)).toEqual([]);
  });

  it("control: the Console page reaches the DropZone and calls /api/console", () => {
    const g = graph(["app/console/page.tsx"]);
    expect(intakeModules(g)).toEqual(expect.arrayContaining(["components/console/DropZone.tsx", "components/console/ConsoleScreen.tsx"]));
    expect([...g.values()].some((src) => src.includes("/api/console/inspect"))).toBe(true);
  });
});
