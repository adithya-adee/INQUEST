import { describe, expect, it } from "vitest";
import { GATE_ERRORS } from "@inquest/cli";
import { blockedHeadline } from "@/components/card/BuyPanel";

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
