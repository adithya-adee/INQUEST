// @vitest-environment jsdom
// The Console's "Inspect a pack" dialog, rendered in jsdom and driven like a user: it opens from the
// button, Esc and the backdrop close it and focus goes back to the button, Tab stays inside, choosing
// a sample closes it and starts the inspection, and an invalid upload keeps it open with the error.
// fetch and XMLHttpRequest are stubbed; nothing leaves the test.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Report } from "@inquest/core";
import { ConsoleScreen, type Inspected } from "@/components/console/ConsoleScreen";
import { wrapTarget } from "@/components/console/PackDialog";
import type { SampleRow } from "@/components/console/SampleList";

// jsdom replaces the global URL, so resolve the fixture as a path.
const HERE = dirname(fileURLToPath(import.meta.url));
const PASS = JSON.parse(readFileSync(resolve(HERE, "../../fixtures/report_collectible_pass.json"), "utf8")) as Report;
const SAMPLES: SampleRow[] = [
  { file: "cindermaw-clean.zip", group: "Cindermaw", label: "As listed", note: "7 documents from the seller" },
  { file: "cindermaw-forged-slab.zip", group: "Cindermaw", label: "Forged slab", note: "Grading certificate doesn't match the vault" },
];
const INSPECTED: Inspected = {
  packId: "pk_test",
  assetId: PASS.asset_id,
  known: true,
  report: PASS,
  runMs: 12,
  source: { kind: "sample", file: "cindermaw-clean.zip" },
  documents: [],
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom has no showModal/close or matchMedia. Reduced motion: the reveal runs without pauses.
  const proto = window.HTMLDialogElement.prototype;
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
  window.matchMedia = ((q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} })) as never;
});

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <ConsoleScreen samples={SAMPLES} initialRows={[]} initial={null} mode="simulated" network="simulated" explorer="cluster=devnet" enclave={false} embed={false} />,
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  document.documentElement.style.overflow = "";
});

const dialog = () => document.querySelector("dialog")!;
const button = (name: RegExp | string) => {
  const b = [...document.querySelectorAll<HTMLButtonElement>("button")].find((x) => (typeof name === "string" ? x.textContent === name : name.test(x.textContent ?? "")));
  if (!b) throw new Error(`no button ${name}`);
  return b;
};
const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const key = (el: Element, k: string, shiftKey = false) => act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true })));
const openDialog = async () => {
  await click(button("Inspect a pack"));
  expect(dialog().open).toBe(true);
};

describe("Inspect a pack dialog", () => {
  it("is closed at first; the empty state offers Inspect a pack", () => {
    expect(dialog().open).toBe(false);
    expect(document.body.textContent).toContain("No pack inspected yet.");
    expect(button("Inspect a pack").getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("opens from the button: labelled, modal, focus inside, page scroll locked", async () => {
    await openDialog();
    const d = dialog();
    expect(d.getAttribute("aria-modal")).toBe("true");
    expect(document.getElementById(d.getAttribute("aria-labelledby")!)?.textContent).toBe("Inspect a pack");
    expect(d.contains(document.activeElement)).toBe(true);
    expect(d.querySelector('input[type="file"]')).not.toBeNull();
    expect(d.textContent).toContain("Use a sample");
    expect(document.documentElement.style.overflow).toBe("hidden");
  });

  it("Esc closes it, focus returns to the button and the page scrolls again", async () => {
    await openDialog();
    await key(dialog(), "Escape");
    expect(dialog().open).toBe(false);
    expect(document.activeElement).toBe(button("Inspect a pack"));
    expect(document.documentElement.style.overflow).toBe("");
  });

  it("a click on the backdrop closes it; a click inside doesn't", async () => {
    await openDialog();
    await click(dialog().querySelector("p")!);
    expect(dialog().open).toBe(true);
    await click(dialog());
    expect(dialog().open).toBe(false);
    expect(document.activeElement).toBe(button("Inspect a pack"));
  });

  it("the Close button closes it", async () => {
    await openDialog();
    await click(button(/Close/));
    expect(dialog().open).toBe(false);
  });

  it("Tab wraps from the last control to the first, Shift+Tab from the first to the last", async () => {
    await openDialog();
    const items = [...dialog().querySelectorAll<HTMLElement>("button, a[href], input")];
    const first = items[0]!;
    const last = items[items.length - 1]!;
    last.focus();
    await key(dialog(), "Tab");
    expect(document.activeElement).toBe(first);
    await key(dialog(), "Tab", true);
    expect(document.activeElement).toBe(last);
  });

  it("choosing a sample closes it and starts the inspection at once", async () => {
    let answer!: (r: Response) => void;
    const fetch = vi.fn(() => new Promise<Response>((r) => (answer = r)));
    vi.stubGlobal("fetch", fetch);
    await openDialog();
    await click(dialog().querySelector('button[aria-label="Use sample cindermaw-clean.zip"]')!);

    expect(dialog().open).toBe(false);
    expect(fetch).toHaveBeenCalledWith("/api/console/inspect", expect.objectContaining({ method: "POST", body: JSON.stringify({ sample: "cindermaw-clean.zip" }) }));
    expect(host.textContent).toContain("Reading the pack…");
    expect(host.textContent).toContain("cindermaw-clean.zip");
    expect(host.textContent).toContain("Reading documents…");
    expect(host.textContent).toContain("Waiting");
    expect(button("Inspect another pack").getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button("Inspect another pack"));
    await click(button("Inspect another pack")); // unavailable while the pack is read
    expect(dialog().open).toBe(false);

    await act(async () => answer(new Response(JSON.stringify(INSPECTED), { status: 200 })));
    await act(async () => {});
    expect(host.textContent).toContain("Verified");
    expect(host.textContent).not.toContain("Waiting");
    expect(button("Publish to Solana").disabled).toBe(false);
    expect(button("Inspect another pack").getAttribute("aria-disabled")).toBe("false");
  });

  it("an invalid file keeps it open with the error, and nothing is uploaded", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("XMLHttpRequest", vi.fn());
    await openDialog();
    const input = dialog().querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["hello"], "notes.txt", { type: "text/plain" })] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));

    expect(dialog().open).toBe(true);
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("notes.txt isn't a .zip. Zip the pack's manifest.json and PDFs and try again.");
    expect(fetch).not.toHaveBeenCalled();
    expect(XMLHttpRequest).not.toHaveBeenCalled();
    expect(host.textContent).toContain("No pack inspected yet.");
  });

  it("a server error reopens it with the message, so the fix happens where the pack is chosen", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "The evidence API didn't answer." }), { status: 502 })));
    await openDialog();
    await click(dialog().querySelector('button[aria-label="Use sample cindermaw-forged-slab.zip"]')!);
    await act(async () => {});

    expect(dialog().open).toBe(true);
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("The evidence API didn't answer.");
    expect(host.textContent).toContain("No pack inspected yet.");
  });

  it("a fresh open clears the last error", async () => {
    await openDialog();
    const input = dialog().querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "pack.rar")] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(dialog().querySelector('[role="alert"]')).not.toBeNull();
    await key(dialog(), "Escape");
    await openDialog();
    expect(dialog().querySelector('[role="alert"]')).toBeNull();
  });
});

describe("wrapTarget", () => {
  const items = ["a", "b", "c"];
  it("wraps at the ends and leaves the middle to the browser", () => {
    expect(wrapTarget(items, "c", false)).toBe("a");
    expect(wrapTarget(items, "a", true)).toBe("c");
    expect(wrapTarget(items, "b", false)).toBeNull();
    expect(wrapTarget(items, "b", true)).toBeNull();
  });
  it("pulls focus back in from outside, and does nothing with no controls", () => {
    expect(wrapTarget(items, "z", false)).toBe("a");
    expect(wrapTarget(items, null, true)).toBe("c");
    expect(wrapTarget([], "a", false)).toBeNull();
  });
});
