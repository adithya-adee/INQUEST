// Private simulator app keys: format (dstack-types AppKeys, KeyProvider::None), derivation of the
// enclave signer (pinned against the captured simulator quote), overwrite refusal, file mode,
// and the refusal of the public upstream keys (scripts/appkeys.ts + simulator.sh --devnet).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AppKeysError,
  PUBLIC_SIMULATOR_PUBKEY,
  appKeysFingerprint,
  checkAppKeysFile,
  deriveSeed,
  enclavePubkeyFor,
  generateAppKeys,
  isPublicAppKeys,
  parseAppKeys,
  signerFromSeed,
  writeNewAppKeys,
} from "../src/index.js";

const SIM_QUOTE = JSON.parse(readFileSync(new URL("./fixtures/sim-quote.json", import.meta.url), "utf8")) as { pubkey: string };
const tmp = () => mkdtempSync(join(tmpdir(), "inquest-appkeys-"));
const SCRIPT = new URL("../scripts/appkeys.ts", import.meta.url).pathname;
const ENCLAVE_DIR = new URL("..", import.meta.url).pathname;
const runCli = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], { cwd: ENCLAVE_DIR, encoding: "utf8" });

describe("generated appkeys", () => {
  it("has the dstack AppKeys shape with fresh key material", () => {
    const a = generateAppKeys();
    expect(Object.keys(a)).toHaveLength(7); // field names and order are checked one by one below and by parseAppKeys
    expect(a.disk_crypt_key).toMatch(/^[0-9a-f]{64}$/);
    expect(a.env_crypt_key).toMatch(/^[0-9a-f]{64}$/);
    expect(a.k256_key).toMatch(/^[0-9a-f]{64}$/);
    expect(a.k256_signature).toBe("00".repeat(65));
    expect(a.gateway_app_id).toBe("any");
    const ca = new X509Certificate(a.ca_cert);
    expect(ca.ca).toBe(true);
    expect(ca.checkPrivateKey(createPrivateKey(a.key_provider.None.key))).toBe(true);
    expect(parseAppKeys(JSON.stringify(a))).toEqual(a);
    const b = generateAppKeys();
    for (const k of ["disk_crypt_key", "env_crypt_key", "k256_key"] as const) expect(b[k]).not.toBe(a[k]);
    expect(enclavePubkeyFor(b)).not.toBe(enclavePubkeyFor(a));
    expect(isPublicAppKeys(a)).toBe(false);
  });

  it("derives the enclave signer exactly as dstack GetKey + identity.ts do", async () => {
    const a = generateAppKeys();
    const seed = deriveSeed(a, "inquest/publisher/v1");
    expect((await signerFromSeed(seed)).address).toBe(enclavePubkeyFor(a));
    // The storage key is another path off the same root.
    expect(Buffer.from(deriveSeed(a, "inquest/storage/v1")).equals(Buffer.from(seed))).toBe(false);
  });

  it("the public upstream keys yield the signer of the captured simulator quote", () => {
    expect(SIM_QUOTE.pubkey).toBe(PUBLIC_SIMULATOR_PUBKEY);
  });

  it.each([
    ["not JSON", "{", /not JSON/],
    ["short k256_key", { k256_key: "ab" }, /k256_key must be 32 bytes/],
    ["k256_key = 0", { k256_key: "00".repeat(32) }, /not a valid secp256k1/],
    ["bad signature", { k256_signature: "00" }, /k256_signature/],
    ["no CA", { ca_cert: "x" }, /ca_cert/],
    ["KMS provider", { key_provider: { Kms: {} } }, /key_provider/],
  ])("rejects %s without quoting key bytes", (_n, patch, re) => {
    const a = generateAppKeys();
    const text = typeof patch === "string" ? patch : JSON.stringify({ ...a, ...patch });
    let msg = "";
    try {
      parseAppKeys(text);
    } catch (e) {
      expect(e).toBeInstanceOf(AppKeysError);
      msg = (e as Error).message;
    }
    expect(msg).toMatch(re);
    expect(msg).not.toContain(a.k256_key);
  });

  it("rejects a CA key that does not match the certificate", () => {
    const a = generateAppKeys();
    const b = generateAppKeys();
    expect(() => parseAppKeys(JSON.stringify({ ...a, key_provider: b.key_provider }))).toThrow(/does not match/);
  });
});

describe("writing appkeys", () => {
  it("writes mode 0600 in a new 0700 dir and refuses to overwrite", () => {
    const dir = join(tmp(), "nested");
    const path = join(dir, "enclave-appkeys.json");
    const { pubkey } = writeNewAppKeys(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const text = readFileSync(path, "utf8");
    expect(enclavePubkeyFor(parseAppKeys(text))).toBe(pubkey);
    expect(() => writeNewAppKeys(path)).toThrow(/already exists; refusing to overwrite/);
    expect(readFileSync(path, "utf8")).toBe(text);
    const c = checkAppKeysFile(path);
    expect(c).toEqual({ pubkey, fingerprint: appKeysFingerprint(text), public: false, looseMode: false });
  });

  it("check: flags group/other-readable files and the upstream copy", () => {
    const dir = tmp();
    const a = generateAppKeys();
    const path = join(dir, "a.json");
    writeFileSync(path, JSON.stringify(a), { mode: 0o644 });
    expect(checkAppKeysFile(path).looseMode).toBe(true);
    // Same app root as the "upstream" file -> public, even if reformatted.
    const up = join(dir, "upstream.json");
    writeFileSync(up, JSON.stringify(a, null, 4));
    expect(checkAppKeysFile(path, up).public).toBe(true);
    expect(checkAppKeysFile(path, join(dir, "missing.json")).public).toBe(false);
  });
});

describe("appkeys CLI (pnpm enclave:appkeys, simulator.sh --devnet check)", () => {
  it("generate prints the path and pubkey but never key bytes; a second run refuses", () => {
    const out = join(tmp(), "k.json");
    const r = runCli(["generate", "--out", out]);
    expect(r.status).toBe(0);
    const keys = parseAppKeys(readFileSync(out, "utf8"));
    expect(r.stdout).toContain(enclavePubkeyFor(keys));
    for (const secret of [keys.k256_key, keys.disk_crypt_key, keys.env_crypt_key, "PRIVATE KEY"]) {
      expect(r.stdout + r.stderr).not.toContain(secret);
    }
    const again = runCli(["generate", "--out", out]);
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/refusing to overwrite/);
  });

  it("check --require-private passes a private file and refuses the public upstream keys", () => {
    const dir = tmp();
    const priv = join(dir, "priv.json");
    writeNewAppKeys(priv);
    expect(runCli(["check", priv, "--require-private"]).status).toBe(0);
    // A file whose app root matches the "upstream" copy is public.
    const up = join(dir, "up.json");
    writeFileSync(up, readFileSync(priv));
    const r = runCli(["check", priv, "--upstream", up, "--require-private"]);
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/PUBLIC upstream dstack simulator app keys/);
    // Without --require-private (localnet), public keys are reported but allowed.
    expect(runCli(["check", priv, "--upstream", up]).status).toBe(0);
  });

  it("simulator.sh start --devnet refuses without ENCLAVE_APPKEYS before touching anything", () => {
    const sh = new URL("../scripts/simulator.sh", import.meta.url).pathname;
    const r = spawnSync("bash", [sh, "start", "--devnet"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", DSTACK_SIM_PORT: "65001", ENCLAVE_QE_PORT: "65002", DSTACK_SIM_CONTAINER: "inquest-test-none" },
    });
    expect(r.status).not.toBe(0);
    // Either the simulator is not built here (CI), or the --devnet check refuses; both stop before start.
    expect(r.stderr).toMatch(/simulator not built|ENCLAVE_APPKEYS is not set/);
    expect(spawnSync("bash", [sh, "status", "--devnet"], { encoding: "utf8" }).stderr).toMatch(/--devnet only applies to start/);
  });
});
