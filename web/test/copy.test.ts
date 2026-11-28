import { describe, expect, it } from "vitest";
import { GATE_ERRORS } from "@inquest/cli";
import { blockedHeadline } from "@/components/card/BuyPanel";
import { ROW_WORD, checkCopy, isNeutral, rowState } from "@/lib/shared/checks";

describe("blocked panel headline", () => {
  it("says the verification was revoked when a failed report closed it", () => {
    expect(blockedHeadline("AttestationMissing", true, "card")).toBe("This card's verification was revoked");
  });

  it("says there is no verification when nothing was ever published", () => {
    expect(blockedHeadline("AttestationMissing", false, "property")).toBe("This property has no verification on Solana");
  });

  it("explains every gate error in its own words, never repeating the stamp", () => {
    for (const name of Object.values(GATE_ERRORS)) {
      const h = blockedHeadline(name, false, "card");
      expect(h).not.toMatch(/blocked by solana/i);
      expect(h.length).toBeGreaterThan(10);
    }
    expect(blockedHeadline("Expired", false, "card")).toBe("This card's verification has expired");
    expect(blockedHeadline("SomethingNew", false, "card")).toBe("The gate program refused this purchase");
  });
});

describe("check rows", () => {
  it("C08 reads as Issuer signatures, by its report name or its ID", () => {
    expect(checkCopy("pdf_signatures", "C08").label).toBe("Issuer signatures");
    expect(checkCopy("anything", "C08").label).toBe("Issuer signatures");
    expect(checkCopy("pdf_signatures", "C08").failed).toMatch(/signature/);
  });

  it("the seven slots keep their own copy, and unknown checks fall back to their ID", () => {
    expect(checkCopy("owner_match", "C02").label).toBe("Owner matches");
    expect(checkCopy("mystery", "C09")).toEqual({ label: "C09", failed: "C09 failed." });
  });

  it("each status has its own row state; only failed reads as Failed", () => {
    const cases = [
      ["verified", "passed", "Passed"],
      ["manual_review", "review", "Needs review"],
      ["not_checked", "not_checked", "Not checked"],
      ["source_unavailable", "unavailable", "Source unavailable"],
      ["failed", "failed", "Failed"],
    ] as const;
    for (const [status, state, word] of cases) {
      expect(rowState(status)).toBe(state);
      expect(ROW_WORD[rowState(status)]).toBe(word);
    }
    expect(Object.values(ROW_WORD).filter((w) => w === "Failed")).toHaveLength(1);
  });

  it("review, not checked and source unavailable are neutral; passed and failed are not", () => {
    expect(isNeutral(rowState("manual_review"))).toBe(true);
    expect(isNeutral(rowState("not_checked"))).toBe(true);
    expect(isNeutral(rowState("source_unavailable"))).toBe(true);
    expect(isNeutral(rowState("verified"))).toBe(false);
    expect(isNeutral(rowState("failed"))).toBe(false);
  });

});
