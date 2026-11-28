// code_hash guard (plan §3.6, §6.1 "A missing code_hash stops the service from starting").
import { describe, it, expect, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ConfigError, loadConfig, type GitProbe } from "../src/config.js";
import { decryptSecret, encryptSecret, newPackSecret } from "../src/secrets.js";

const HEAD = "5e2b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b";
const probe = (head: string | null = HEAD, dirty: string[] | null = []): GitProbe => ({ head: () => head, dirty: () => dirty });
const ENV = { INQUEST_CODE_HASH: HEAD, API_KEY: "k", PACK_SECRET_KEY: "s" };
const load = (env: Record<string, string | undefined>, p = probe(), warn = vi.fn()) => loadConfig(env, p, warn);

describe("INQUEST_CODE_HASH", () => {
  it.each([["missing", undefined], ["empty", ""], ["blank", "   "]])("%s -> refuses to start", (_, v) => {
    expect(() => load({ ...ENV, INQUEST_CODE_HASH: v })).toThrow(/INQUEST_CODE_HASH is not set/);
  });
  it.each(["xyz1234", "abc12", "5E2B9C0 extra", "a".repeat(41)])("not a git commit (%s) -> refuses", (v) => {
    expect(() => load({ ...ENV, INQUEST_CODE_HASH: v })).toThrow(ConfigError);
  });
  it("full or abbreviated HEAD is accepted", () => {
    expect(load(ENV).codeHash).toBe(HEAD);
    expect(load({ ...ENV, INQUEST_CODE_HASH: HEAD.slice(0, 7) }).codeHash).toBe(HEAD.slice(0, 7));
  });
  it("a commit other than HEAD -> refuses", () => {
    expect(() => load({ ...ENV, INQUEST_CODE_HASH: "1234567" })).toThrow(/does not match HEAD/);
  });
  it("git unavailable -> refuses (cannot verify)", () => {
    expect(() => load(ENV, probe(null))).toThrow(/cannot read git HEAD/);
    expect(() => load(ENV, probe(HEAD, null))).toThrow(/cannot read git status/);
  });
});

describe("dirty working tree", () => {
  const dirty = probe(HEAD, [" M evidence-api/src/checks.ts"]);
  it("is rejected by default and names the files", () => {
    expect(() => load(ENV, dirty)).toThrow(/uncommitted changes[\s\S]*checks\.ts/);
  });
  it.each(["true", "yes", "0", ""])("INQUEST_ALLOW_DIRTY=%s does not override", (v) => {
    expect(() => load({ ...ENV, INQUEST_ALLOW_DIRTY: v }, dirty)).toThrow(ConfigError);
  });
  it("INQUEST_ALLOW_DIRTY=1 starts, with a loud warning", () => {
    const warn = vi.fn();
    const cfg = load({ ...ENV, INQUEST_ALLOW_DIRTY: "1" }, dirty, warn);
    expect(cfg.allowDirty).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toMatch(/UNCOMMITTED[\s\S]*Never use this for demo/);
  });
  it("a clean tree starts without a warning", () => {
    const warn = vi.fn();
    expect(load(ENV, probe(), warn).allowDirty).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("other required settings", () => {
  it.each(["API_KEY", "PACK_SECRET_KEY"])("missing %s -> refuses", (k) => {
    expect(() => load({ ...ENV, [k]: undefined })).toThrow(new RegExp(`${k} is not set`));
  });
  it("port comes from PORT, else EVIDENCE_API_URL, else 8000", () => {
    expect(load(ENV).port).toBe(8000);
    expect(load({ ...ENV, EVIDENCE_API_URL: "http://localhost:9100" }).port).toBe(9100);
    expect(load({ ...ENV, EVIDENCE_API_URL: "http://localhost:9100", PORT: "7000" }).port).toBe(7000);
  });
});

describe("pack secret encryption", () => {
  const s = newPackSecret();
  const e = encryptSecret("key", "pk_a", s);
  it("round-trips", () => expect(decryptSecret("key", "pk_a", e).equals(s)).toBe(true));
  it("wrong key fails", () => expect(() => decryptSecret("other", "pk_a", e)).toThrow());
  it("secret file moved to another pack fails", () => expect(() => decryptSecret("key", "pk_b", e)).toThrow());
  it("does not contain the secret in clear", () => expect(JSON.stringify(e)).not.toContain(s.toString("hex")));
});

describe("server process", () => {
  it("exits 1 without INQUEST_CODE_HASH and never listens", () => {
    const env: NodeJS.ProcessEnv = { ...process.env, API_KEY: "k", PACK_SECRET_KEY: "s", INQUEST_ENV_FILE: "none", PORT: "0" };
    delete env.INQUEST_CODE_HASH;
    const r = spawnSync(process.execPath, ["--import", "tsx", "src/server.ts"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)), env, encoding: "utf8", timeout: 30_000,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("INQUEST_CODE_HASH is not set");
    expect(r.stdout).not.toContain("listening");
  }, 40_000);
});
