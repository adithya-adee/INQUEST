// Regressions for the PR #8 code review.
import { describe, expect, it } from "vitest";
import { formatEnvFile, parseEnvFile, assertEnvValue } from "../local/env-file.js";
import { isOurProcess } from "../local/runtime.js";
import { enclaveUrl } from "../local/signer.js";

describe("env file quoting", () => {
  it("round-trips paths and URLs with spaces and special characters", () => {
    const vars = {
      ADMIN_KEYPAIR: "/Users/Jane Doe/INQUEST (copy)/.localnet/keys/admin.json",
      ENCLAVE_URL: "http://127.0.0.1:8787/app%20x/~y",
      RPC_URL: "http://127.0.0.1:8899",
    };
    const text = formatEnvFile(vars);
    expect(text).toContain("ADMIN_KEYPAIR='/Users/Jane Doe/INQUEST (copy)/.localnet/keys/admin.json'");
    expect(text).toContain("RPC_URL=http://127.0.0.1:8899");
    expect(parseEnvFile(text)).toEqual(vars);
  });

  it.each(["it's", "a\nb", "a\rb", "a\0b"])("refuses unrepresentable value %j up front", (v) => {
    expect(() => assertEnvValue("X", v)).toThrow(/quote or newline/);
    expect(() => formatEnvFile({ X: v })).toThrow();
  });

  it("still refuses an unquoted unsafe value when parsing", () => {
    expect(() => parseEnvFile("X=a b\n")).toThrow(/unsafe value/);
  });
});

describe("isOurProcess (pid reuse guard)", () => {
  const self = process.pid; // a live pid we can probe
  it("accepts a live pid running the expected program", () => {
    expect(isOurProcess("validator", self, () => "solana-test-validator --reset --ledger x")).toBe(true);
    expect(isOurProcess("api", self, () => "node tsx src/server.ts")).toBe(true);
  });
  it("refuses a live pid now running something else", () => {
    expect(isOurProcess("validator", self, () => "/Applications/Editor.app/Contents/MacOS/Editor")).toBe(false);
    expect(isOurProcess("api", self, () => null)).toBe(false);
  });
  it("refuses a dead pid without asking ps", () => {
    let asked = false;
    expect(isOurProcess("validator", 2 ** 22 + 12345, () => ((asked = true), "solana-test-validator"))).toBe(false);
    expect(asked).toBe(false);
  });
});

describe("enclaveUrl", () => {
  it("keeps a base path", () => {
    expect(enclaveUrl("https://gw.example/app-123", "/publish")).toBe("https://gw.example/app-123/publish");
    expect(enclaveUrl("http://127.0.0.1:8787/", "/health")).toBe("http://127.0.0.1:8787/health");
  });
  it("refuses a query or fragment", () => {
    expect(() => enclaveUrl("http://127.0.0.1:8787/?token=x", "/health")).toThrow(/query or fragment/);
    expect(() => enclaveUrl("http://127.0.0.1:8787/#x", "/health")).toThrow(/query or fragment/);
  });
});
