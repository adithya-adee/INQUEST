import { describe, expect, it } from "vitest";
import type { Report } from "@inquest/core";
import type { PublishView } from "@/lib/shared/chain-types";
import { resetDemo } from "@/lib/server/reset";
import type { CurrentPack } from "@/lib/server/state";

const pack = (assetId: string, scenario: string, packId = `pk_${assetId}_${scenario}`): CurrentPack => ({
  packId,
  scenario,
  dir: `fixtures/x/${scenario}`,
  packSecret: "00",
  report: { asset_id: assetId } as Report,
});

function fakeChain(mode: "simulated" | "devnet") {
  const published: string[] = [];
  let resets = 0;
  return {
    published,
    resets: () => resets,
    chain: {
      mode,
      reset: async () => {
        resets += 1;
      },
      publish: async (packId: string): Promise<PublishView> => {
        published.push(packId);
        return { mode, assetId: "", action: "create", attestation: "a", signatures: ["s"] };
      },
    },
  };
}

describe("Reset demo", () => {
  it("simulated: clears the chain and the session's packs, publishes nothing", async () => {
    const f = fakeChain("simulated");
    const packs = new Map([["INQ-CL-2026-0001", pack("INQ-CL-2026-0001", "forged_slab")]]);
    const r = await resetDemo({ chain: f.chain, packs, inspectListed: async () => { throw new Error("not called"); } });
    expect(r).toEqual({ mode: "simulated", republished: [] });
    expect(f.resets()).toBe(1);
    expect(packs.size).toBe(0);
    expect(f.published).toEqual([]);
  });

  it("devnet: republishes the clean pack for each inspected asset, and clears nothing", async () => {
    const f = fakeChain("devnet");
    const packs = new Map([
      ["INQ-CL-2026-0001", pack("INQ-CL-2026-0001", "forged_slab")],
      ["INQ-IN-2026-0001", pack("INQ-IN-2026-0001", "tampered_owner")],
    ]);
    const inspected: string[] = [];
    const r = await resetDemo({
      chain: f.chain,
      packs,
      inspectListed: async (assetId, scenario, dir) => {
        inspected.push(`${assetId}:${scenario}:${dir}`);
        return pack(assetId, scenario);
      },
    });
    expect(inspected).toEqual([
      "INQ-CL-2026-0001:clean:fixtures/collectibles/cindermaw/clean",
      "INQ-IN-2026-0001:clean:fixtures/packs/clean",
    ]);
    expect(f.published).toEqual(["pk_INQ-CL-2026-0001_clean", "pk_INQ-IN-2026-0001_clean"]);
    expect(f.resets()).toBe(0);
    expect(packs.get("INQ-CL-2026-0001")?.scenario).toBe("clean");
    expect(r.republished.map((x) => x.assetId)).toEqual(["INQ-CL-2026-0001", "INQ-IN-2026-0001"]);
  });

  it("devnet: does nothing when nothing was inspected", async () => {
    const f = fakeChain("devnet");
    const r = await resetDemo({ chain: f.chain, packs: new Map(), inspectListed: async () => { throw new Error("not called"); } });
    expect(r.republished).toEqual([]);
    expect(f.published).toEqual([]);
  });
});
