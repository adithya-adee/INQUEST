import { describe, expect, it } from "vitest";
import { parseSetupArgs, planSetup, runSetup } from "../src/index.js";
import { A, V } from "./fixture.js";

describe("setup-sas", () => {
  it("plans credential + schema at the fixture addresses", async () => {
    const p = await planSetup(A(V.keys.admin), A(V.keys.publisher));
    expect(p.credential).toBe(V.derivation.credential);
    expect(p.schema).toBe(V.derivation.schema);
    expect(p.credentialIx.data![0]).toBe(0);
    expect(p.schemaIx.data![0]).toBe(1);
  });

  it("refuses admin == publisher", async () => {
    await expect(planSetup(A(V.keys.admin), A(V.keys.admin))).rejects.toThrow(/different/);
  });

  it("defaults to dry run; --send requires --rpc", () => {
    expect(parseSetupArgs([]).send).toBe(false);
    expect(parseSetupArgs(["--dry-run"]).send).toBe(false);
    expect(() => parseSetupArgs(["--send"])).toThrow(/--rpc/);
    expect(() => parseSetupArgs(["--send", "--dry-run", "--rpc", "http://x"])).toThrow(/exclusive/);
    expect(parseSetupArgs(["--send", "--rpc", "http://127.0.0.1:8899"])).toEqual({ send: true, rpc: "http://127.0.0.1:8899" });
  });

  it("dry run prints .env lines and touches no network or keypair", async () => {
    const out: string[] = [];
    await runSetup(["--admin", V.keys.admin, "--publisher", V.keys.publisher], (l) => out.push(l), () => {});
    expect(out).toEqual([`SAS_CREDENTIAL=${V.derivation.credential}`, `SAS_SCHEMA=${V.derivation.schema}`]);
  });
});
