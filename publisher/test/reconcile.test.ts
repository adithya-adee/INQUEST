import { describe, expect, it } from "vitest";
import { SAS_PROGRAM_ID, parseReport, plan, reconcile, toHex, type PublisherContext, type Verdict } from "../src/index.js";
import { A, V, fixtureReport } from "./fixture.js";
import { FakeChain } from "./fake-chain.js";

const ctx: PublisherContext = {
  credential: A(V.derivation.credential),
  schema: A(V.derivation.schema),
  publisher: A(V.keys.publisher),
};
const att = A(V.derivation.attestation);
const pass = () => parseReport(fixtureReport());
const verdict = (overall: "FAIL" | "REVIEW") =>
  parseReport({ schema_version: "inquest-report-v1", asset_id: V.fields.asset_id, overall });

describe("plan (contract §10 table)", () => {
  it.each<[Verdict, boolean, string, string[]]>([
    ["PASS", false, "create", ["create"]],
    ["PASS", true, "refresh", ["close", "create"]],
    ["FAIL", true, "revoke", ["close"]],
    ["REVIEW", true, "revoke", ["close"]],
    ["FAIL", false, "noop", []],
    ["REVIEW", false, "noop", []],
  ])("%s + exists=%s -> %s", (v, exists, action, steps) => {
    expect(plan(v, exists)).toEqual({ action, steps });
  });

  it("FAIL / REVIEW never plan a create", () => {
    for (const v of ["FAIL", "REVIEW"] as const) for (const e of [true, false]) expect(plan(v, e).steps).not.toContain("create");
  });
});

describe("reconcile executor", () => {
  it("PASS + none -> one CreateAttestation; account bytes == fixture account_hex", async () => {
    const chain = new FakeChain();
    const res = await reconcile(pass(), ctx, chain);
    expect(res).toEqual({ asset_id: V.fields.asset_id, attestation: att, action: "create", signatures: ["sig1"] });
    expect(chain.tags()).toEqual([[6]]);
    expect(toHex(chain.accounts.get(att)!.data)).toBe(V.account_hex);
  });

  it("running the same PASS twice is a no-op the second time", async () => {
    const chain = new FakeChain();
    await reconcile(pass(), ctx, chain);
    const res = await reconcile(pass(), ctx, chain);
    expect(res.action).toBe("unchanged");
    expect(res.signatures).toEqual([]);
    expect(chain.sent).toHaveLength(1);
  });

  it("PASS + exists with new data -> close + create in ONE transaction", async () => {
    const chain = new FakeChain();
    await reconcile(pass(), ctx, chain);
    const updated = parseReport({ ...fixtureReport(), nav: { currency: "INR", total_minor: "1300000000" } });
    const res = await reconcile(updated, ctx, chain);
    expect(res.action).toBe("refresh");
    expect(res.signatures).toHaveLength(1);
    expect(chain.tags()).toEqual([[6], [7, 6]]);
    expect(toHex(chain.accounts.get(att)!.data)).not.toBe(V.account_hex);
  });

  it("PASS + exists with a new expiry -> refresh", async () => {
    const chain = new FakeChain();
    await reconcile(pass(), ctx, chain);
    const res = await reconcile(parseReport({ ...fixtureReport(), expires_at: V.expiry + 60 }), ctx, chain);
    expect(res.action).toBe("refresh");
  });

  it.each(["FAIL", "REVIEW"] as const)("%s + exists -> revoke, then running again is a no-op", async (v) => {
    const chain = new FakeChain();
    await reconcile(pass(), ctx, chain);
    const first = await reconcile(verdict(v), ctx, chain);
    expect(first.action).toBe("revoke");
    expect(chain.accounts.has(att)).toBe(false);
    const second = await reconcile(verdict(v), ctx, chain);
    expect(second).toEqual({ asset_id: V.fields.asset_id, attestation: att, action: "noop", signatures: [] });
    expect(chain.tags()).toEqual([[6], [7]]);
  });

  it.each(["FAIL", "REVIEW"] as const)("%s + none -> no-op, never creates", async (v) => {
    const chain = new FakeChain();
    const res = await reconcile(verdict(v), ctx, chain);
    expect(res.action).toBe("noop");
    expect(chain.sent).toEqual([]);
  });

  it("refuses an account at the attestation address not owned by SAS", async () => {
    const chain = new FakeChain();
    chain.accounts.set(att, { owner: A("11111111111111111111111111111111"), data: new Uint8Array() });
    await expect(reconcile(pass(), ctx, chain)).rejects.toThrow(/not SAS/);
    expect(chain.sent).toEqual([]);
  });

  it("a SAS-owned account with foreign content is refreshed, not trusted", async () => {
    const chain = new FakeChain();
    await reconcile(pass(), ctx, chain);
    const acc = chain.accounts.get(att)!;
    const tampered = acc.data.slice();
    tampered[101] = 3; // overall = REVIEW
    chain.accounts.set(att, { owner: SAS_PROGRAM_ID, data: tampered });
    expect((await reconcile(pass(), ctx, chain)).action).toBe("refresh");
    expect(toHex(chain.accounts.get(att)!.data)).toBe(V.account_hex);
  });
});
