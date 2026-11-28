import { describe, expect, it } from "vitest";
import type { Report } from "@inquest/core";
import type { PublishView } from "@/lib/shared/chain-types";
import { resetDemo } from "@/lib/server/reset";
import type { CurrentPack, LastPublish } from "@/lib/server/state";

const pack = (assetId: string, file: string, packId = `pk_${assetId}_${file}`): CurrentPack => ({
  packId,
  source: { kind: "sample", file },
  files: new Map(),
  packSecret: "00",
  report: { asset_id: assetId } as Report,
});

function fakeChain(mode: "simulated" | "chain") {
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
const notCalled = async (): Promise<CurrentPack> => {
  throw new Error("not called");
};

describe("Reset demo", () => {
  it("simulated: clears the chain, the session's packs and publish log, publishes nothing", async () => {
    const f = fakeChain("simulated");
    const packs = new Map([["INQ-CL-2026-0001", pack("INQ-CL-2026-0001", "cindermaw-forged-slab.zip")]]);
    const publishes = new Map<string, LastPublish>([["INQ-CL-2026-0001", { packId: "p", action: "revoke" }]]);
    const r = await resetDemo({ chain: f.chain, packs, publishes, inspectClean: notCalled });
    expect(r).toEqual({ mode: "simulated", republished: [] });
    expect(f.resets()).toBe(1);
    expect(packs.size).toBe(0);
    expect(publishes.size).toBe(0);
    expect(f.published).toEqual([]);
  });

  it("chain: republishes the clean sample for each inspected catalogue asset, skips unknown assets", async () => {
    const f = fakeChain("chain");
    const packs = new Map([
      ["INQ-CL-2026-0001", pack("INQ-CL-2026-0001", "cindermaw-forged-slab.zip")],
      ["INQ-IN-2026-0001", pack("INQ-IN-2026-0001", "property-tampered-owner.zip")],
      ["INQ-XX-2026-0042", pack("INQ-XX-2026-0042", "mine.zip")],
    ]);
    const publishes = new Map<string, LastPublish>();
    const inspected: string[] = [];
    const r = await resetDemo({
      chain: f.chain,
      packs,
      publishes,
      inspectClean: async (assetId) => {
        inspected.push(assetId);
        const p = pack(assetId, "clean.zip");
        packs.set(assetId, p);
        return p;
      },
    });
    expect(inspected).toEqual(["INQ-CL-2026-0001", "INQ-IN-2026-0001"]);
    expect(f.published).toEqual(["pk_INQ-CL-2026-0001_clean.zip", "pk_INQ-IN-2026-0001_clean.zip"]);
    expect(f.resets()).toBe(0);
    expect(publishes.get("INQ-CL-2026-0001")).toEqual({ packId: "pk_INQ-CL-2026-0001_clean.zip", action: "create" });
    expect(r.republished.map((x) => x.assetId)).toEqual(["INQ-CL-2026-0001", "INQ-IN-2026-0001"]);
  });

  it("chain: does nothing when nothing was inspected", async () => {
    const f = fakeChain("chain");
    const r = await resetDemo({ chain: f.chain, packs: new Map(), publishes: new Map(), inspectClean: notCalled });
    expect(r.republished).toEqual([]);
    expect(f.published).toEqual([]);
  });
});
