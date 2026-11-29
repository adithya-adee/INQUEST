import { describe, expect, it } from "vitest";
import type { Report } from "@inquest/core";
import type { PublishView } from "@/lib/shared/chain-types";
import { resetDemo } from "@/lib/server/reset";
import { MemoryStore, type CurrentPack } from "@/lib/server/state";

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
const notCalled = async (): Promise<string> => {
  throw new Error("not called");
};

describe("Reset demo", () => {
  it("simulated: clears the chain, the session's packs and publish log, publishes nothing", async () => {
    const f = fakeChain("simulated");
    const store = new MemoryStore();
    await store.recordInspected("INQ-CL-2026-0001", pack("INQ-CL-2026-0001", "cindermaw-forged-slab.zip"));
    await store.recordPublish("INQ-CL-2026-0001", { packId: "p", action: "revoke" });
    const r = await resetDemo({ chain: f.chain, store, inspectClean: notCalled });
    expect(r).toEqual({ mode: "simulated", republished: [] });
    expect(f.resets()).toBe(1);
    expect((await store.list()).size).toBe(0);
    expect(f.published).toEqual([]);
  });

  it("chain: republishes the clean sample for each inspected catalogue asset, skips unknown assets", async () => {
    const f = fakeChain("chain");
    const store = new MemoryStore();
    for (const [id, file] of [
      ["INQ-CL-2026-0001", "cindermaw-forged-slab.zip"],
      ["INQ-IN-2026-0001", "property-tampered-owner.zip"],
      ["INQ-XX-2026-0042", "mine.zip"],
    ] as const) {
      await store.recordInspected(id, pack(id, file));
    }
    // A publish record without a pack (e.g. from another web instance) is not an inspected asset.
    await store.recordPublish("INQ-CL-2026-0002", { packId: "p", action: "revoke" });
    const inspected: string[] = [];
    const r = await resetDemo({
      chain: f.chain,
      store,
      inspectClean: async (assetId) => {
        inspected.push(assetId);
        const p = pack(assetId, "clean.zip");
        await store.recordInspected(assetId, p);
        return p.packId;
      },
    });
    expect(inspected).toEqual(["INQ-CL-2026-0001", "INQ-IN-2026-0001"]);
    expect(f.published).toEqual(["pk_INQ-CL-2026-0001_clean.zip", "pk_INQ-IN-2026-0001_clean.zip"]);
    expect(f.resets()).toBe(0);
    expect((await store.get("INQ-CL-2026-0001"))?.published).toEqual({ packId: "pk_INQ-CL-2026-0001_clean.zip", action: "create" });
    expect(r.republished.map((x) => x.assetId)).toEqual(["INQ-CL-2026-0001", "INQ-IN-2026-0001"]);
  });

  it("chain: does nothing when nothing was inspected", async () => {
    const f = fakeChain("chain");
    const r = await resetDemo({ chain: f.chain, store: new MemoryStore(), inspectClean: notCalled });
    expect(r.republished).toEqual([]);
    expect(f.published).toEqual([]);
  });
});
