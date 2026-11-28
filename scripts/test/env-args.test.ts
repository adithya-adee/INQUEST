import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEMO_STEPS, UsageError, parseDemoArgs, parseUpArgs } from "../local/args.js";
import { REQUIRED_ENV_KEYS, assertRequiredEnv, formatEnvFile, parseEnvFile, readEnvFile } from "../local/env-file.js";

const full = Object.fromEntries(REQUIRED_ENV_KEYS.map((k) => [k, `v-${k.toLowerCase()}`]));

describe("env file", () => {
  it("round-trips KEY=value lines with a comment header", () => {
    const vars = { ...full, RPC_URL: "http://127.0.0.1:8899", ADMIN_KEYPAIR: "/a/b/.localnet/keys/admin.json" };
    const text = formatEnvFile(vars, "line one\nline two");
    expect(text.startsWith("# line one\n# line two\n")).toBe(true);
    expect(text).toContain("RPC_URL=http://127.0.0.1:8899\n");
    expect(text.endsWith("\n")).toBe(true);
    expect(parseEnvFile(text)).toEqual(vars);
  });

  it("single-quotes values sh would interpret, so they are read literally", () => {
    for (const v of ["a b", 'a"b', "$HOME", "a;b", "`x`"]) {
      const text = formatEnvFile({ X: v });
      expect(text).toBe(`X='${v}'\n`);
      expect(parseEnvFile(text)).toEqual({ X: v });
    }
    expect(() => formatEnvFile({ X: "a\nb" })).toThrow(/quote or newline/);
    expect(() => formatEnvFile({ "bad-key": "v" })).toThrow(/invalid env key/);
  });

  it("parser rejects malformed lines and skips blanks/comments", () => {
    expect(parseEnvFile("# c\n\nA=1\n")).toEqual({ A: "1" });
    expect(() => parseEnvFile("JUSTAKEY\n")).toThrow(/KEY=value/);
    expect(() => parseEnvFile("A=b c\n")).toThrow(/unsafe/);
  });

  it("requires every key the demo needs", () => {
    expect(() => assertRequiredEnv(full)).not.toThrow();
    const partial: Record<string, string> = { ...full };
    delete partial.SAS_SCHEMA;
    expect(() => assertRequiredEnv(partial)).toThrow(/SAS_SCHEMA/);
  });

  it("readEnvFile explains a missing file", () => {
    const dir = mkdtempSync(join(tmpdir(), "inquest-env-"));
    expect(() => readEnvFile(join(dir, "env"))).toThrow(/pnpm local:up/);
    writeFileSync(join(dir, "env"), formatEnvFile(full));
    expect(readEnvFile(join(dir, "env"))).toEqual(full);
  });
});

describe("local:demo args", () => {
  it("defaults to all steps in order", () => {
    expect(parseDemoArgs([])).toEqual({ steps: [...DEMO_STEPS] });
    expect(parseDemoArgs(["all"])).toEqual({ steps: ["pass", "tamper", "proof", "replay"] });
    expect(parseDemoArgs(["--", "all"])).toEqual({ steps: ["pass", "tamper", "proof", "replay"] });
  });
  it.each(DEMO_STEPS)("accepts %s", (s) => expect(parseDemoArgs([s])).toEqual({ steps: [s] }));
  it("help, unknown and extra steps", () => {
    expect(parseDemoArgs(["--help"])).toEqual({ help: true });
    expect(() => parseDemoArgs(["deploy"])).toThrow(UsageError);
    expect(() => parseDemoArgs(["pass", "tamper"])).toThrow(/at most one/);
  });
});

describe("local:up args", () => {
  it("defaults to API port 8000 and the local signer", () => {
    expect(parseUpArgs([])).toEqual({ apiPort: 8000 });
  });
  it("takes --api-port / LOCAL_API_PORT and validates it", () => {
    expect(parseUpArgs(["--api-port", "8123"])).toEqual({ apiPort: 8123 });
    expect(parseUpArgs([], { LOCAL_API_PORT: "9001" })).toEqual({ apiPort: 9001 });
    expect(() => parseUpArgs(["--api-port", "0"])).toThrow(UsageError);
    expect(() => parseUpArgs(["--api-port", "abc"])).toThrow(UsageError);
    expect(() => parseUpArgs(["--api-port", "8899"])).toThrow(/collides/);
  });
  it("switches to the enclave signer with --enclave-url or ENCLAVE_URL", () => {
    expect(parseUpArgs(["--enclave-url", "http://127.0.0.1:7000"])).toEqual({ apiPort: 8000, enclaveUrl: "http://127.0.0.1:7000" });
    expect(parseUpArgs([], { ENCLAVE_URL: "http://127.0.0.1:7001" })).toEqual({ apiPort: 8000, enclaveUrl: "http://127.0.0.1:7001" });
    expect(() => parseUpArgs(["--enclave-url", "ftp://x"])).toThrow(/unsupported/);
    expect(() => parseUpArgs(["--enclave-url", "not a url"])).toThrow(/invalid enclave URL/);
  });
  it("refuses unknown flags and positionals", () => {
    expect(() => parseUpArgs(["--devnet"])).toThrow(UsageError);
    expect(() => parseUpArgs(["extra"])).toThrow(UsageError);
    expect(parseUpArgs(["-h"])).toEqual({ help: true });
  });
});
