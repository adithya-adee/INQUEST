import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { Report } from "@inquest/core";
import { CheckList } from "@/components/card/CheckList";

const PASS = JSON.parse(readFileSync(new URL("../../fixtures/report_collectible_pass.json", import.meta.url), "utf8")) as Report;
const C08 = (status: string) => ({ id: "C08", name: "pdf_signatures", status, tier: 1, required: false, detail: 'title.pdf: valid, signer CN="Synthetic Land Registry"' });
const render = (report: Report) =>
  renderToStaticMarkup(<CheckList report={report} revealed={report.checks.length} running={false} runMs={12} />);
const PRICE_FAILED = "The price appraisal is more than 90 days old.";
const ROW_WORD_BY_STATUS: Record<string, string> = { manual_review: "Needs review", not_checked: "Not checked", source_unavailable: "Source unavailable" };
const rows = (html: string) => html.match(/<li /g)?.length ?? 0;

describe("CheckList", () => {
  it("before a run, the seven empty rows say Waiting, not Not checked", () => {
    const html = renderToStaticMarkup(<CheckList report={null} revealed={0} running={false} runMs={null} />);
    expect(rows(html)).toBe(7);
    expect(html.match(/Waiting/g)).toHaveLength(7);
    expect(html).not.toContain("Not checked");
  });

  it("a report without C08 shows the seven checks and no signature row", () => {
    const html = render(PASS);
    expect(rows(html)).toBe(7);
    expect(html).not.toContain("Issuer signatures");
  });

  it("C08 in the report adds an Issuer signatures row with its own status", () => {
    const verified = render({ ...PASS, checks: [...PASS.checks, C08("verified")] } as Report);
    expect(rows(verified)).toBe(8);
    expect(verified).toMatch(/Issuer signatures.*Passed/s);

    const failed = render({ ...PASS, checks: [...PASS.checks, C08("failed")] } as Report);
    expect(failed).toMatch(/Issuer signatures.*Failed/s);
  });

  it("manual_review reads Needs review, never Failed, on any check", () => {
    const html = render({ ...PASS, checks: [...PASS.checks, C08("manual_review")] } as Report);
    const c08Row = html.slice(html.indexOf("Issuer signatures"));
    expect(c08Row).toContain("Needs review");
    expect(c08Row).not.toContain("Failed");

    const c04 = render({ ...PASS, checks: PASS.checks.map((c) => (c.id === "C04" ? { ...c, status: "manual_review" } : c)) } as Report);
    expect(c04).toContain("Needs review");
    expect(c04).not.toContain("Failed");
  });

  it.each([
    ["not_checked", "Not checked"],
    ["source_unavailable", "Source unavailable"],
  ])("%s reads %s, never Failed, and has no failure line", (status, word) => {
    const html = render({ ...PASS, checks: PASS.checks.map((c) => (c.id === "C04" ? { ...c, status } : c)) } as Report);
    expect(html).toContain(word);
    expect(html).not.toContain("Failed");
    expect(html).not.toContain(PRICE_FAILED);
  });

  it("a failed check is still Failed, with its failure line", () => {
    const html = render({ ...PASS, checks: PASS.checks.map((c) => (c.id === "C04" ? { ...c, status: "failed" } : c)) } as Report);
    expect(html).toContain("Failed");
    expect(html).toContain(PRICE_FAILED);
  });

  it("the three neutral states use three different icons", () => {
    const iconOf = (status: string) => {
      const html = render({ ...PASS, checks: PASS.checks.map((c) => (c.id === "C04" ? { ...c, status } : c)) } as Report);
      const row = html.slice(html.lastIndexOf("<li", html.indexOf(ROW_WORD_BY_STATUS[status]!)));
      return row.slice(row.indexOf("<svg"), row.indexOf("</svg>"));
    };
    const icons = ["manual_review", "not_checked", "source_unavailable"].map(iconOf);
    expect(new Set(icons).size).toBe(3);
  });
});
