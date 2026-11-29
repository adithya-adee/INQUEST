// Render supervisor checks (src/render.ts, src/bin/render.ts): env, code hash, port, secret
// files (private app keys, existing dev PKI), simulator run dir, child env, log redaction.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { address } from "@solana/kit";
import { GATE_PROGRAM_ID } from "@inquest/publisher";
import {
  APPKEYS_SECRET,
  DEV_PKI_FILES,
  DEV_PKI_SECRETS,
  MIN_SECRET_LEN,
  MIN_TOKEN_LEN,
  UPSTREAM_APPKEYS,
  enclaveChildEnv,
  fingerprintOf,
  generateAppKeys,
  loadOrCreateDevPki,
  loadSecretFiles,
  prepareSimulatorRun,
  redactor,
  renderConfig,
  renderPort,
  resolveCodeHash,
  rpcHost,
  writeNewAppKeys,
} from "../src/index.js";

const ENCLAVE_DIR = new URL("..", import.meta.url).pathname;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const API_KEY = "a".repeat(32); // test values
const TOKEN = "b".repeat(32);
const RPC_KEY = "c".repeat(24);
const RPC_URL = `https://devnet.example-rpc.com/?api-key=${RPC_KEY}`;

// Public devnet addresses (docs/render.md).
const CREDENTIAL = address("5oBfn6ubLZAkU4ZaVjqBAfAD5i2nAYkryCeKC29N9SBE");
const SCHEMA = address("8aMftTjfMiScM74FkcNBgG1CzPoUe1siCrH3wfk4SYVj");
const ENV = {
  RPC_URL,
  SAS_CREDENTIAL: CREDENTIAL,
  SAS_SCHEMA: SCHEMA,
  GATE_PROGRAM_ID: GATE_PROGRAM_ID as string,
  API_KEY,
  ENCLAVE_PUBLISH_TOKEN: TOKEN,
  RENDER_GIT_COMMIT: COMMIT,
};

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), `inquest-render-${p}-`));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A secrets dir as Render mounts it (flat names) and a simulator assets dir. */
function fixture(o: { skipPki?: string[]; noAppkeys?: boolean } = {}) {
  const secrets = tmp("secrets");
  const assets = tmp("assets");
  if (!o.noAppkeys) writeNewAppKeys(join(secrets, APPKEYS_SECRET));
  const pkiDir = join(tmp("pki"), "dev-pki");
  const { pki } = loadOrCreateDevPki(pkiDir);
  for (const f of DEV_PKI_FILES) if (!o.skipPki?.includes(f)) copyFileSync(join(pkiDir, f), join(secrets, `dev-pki-${f}`));
  for (const f of ["dstack-simulator", "app-compose.json", "attestation.bin", "sys-config.json"]) writeFileSync(join(assets, f), f);
  writeFileSync(join(assets, UPSTREAM_APPKEYS), JSON.stringify(generateAppKeys()));
  return { secrets, assets, pki };
}

describe("resolveCodeHash", () => {
  it("takes RENDER_GIT_COMMIT, INQUEST_CODE_HASH or the baked file when they agree", () => {
    expect(resolveCodeHash({ RENDER_GIT_COMMIT: COMMIT }, undefined).codeHash).toBe(COMMIT);
    expect(resolveCodeHash({}, `${COMMIT}\n`).codeHash).toBe(COMMIT);
    expect(resolveCodeHash({ INQUEST_CODE_HASH: COMMIT, RENDER_GIT_COMMIT: COMMIT }, COMMIT).sources).toHaveLength(3);
  });

  it("refuses none, a malformed one, or sources that disagree", () => {
    expect(() => resolveCodeHash({}, undefined)).toThrow(/no code hash/);
    expect(() => resolveCodeHash({ RENDER_GIT_COMMIT: "abc" }, undefined)).toThrow(/40-char/);
    expect(() => resolveCodeHash({ RENDER_GIT_COMMIT: COMMIT }, "f".repeat(40))).toThrow(/disagree/);
  });
});

describe("renderPort", () => {
  it("binds Render's PORT, default 10000", () => {
    expect(renderPort({})).toBe(10000);
    expect(renderPort({ PORT: "10000" })).toBe(10000);
    expect(renderPort({ PORT: "8080" })).toBe(8080);
  });

  it("refuses junk, out of range, and the in-container QE port", () => {
    for (const p of ["abc", "0", "70000", "10.5"]) expect(() => renderPort({ PORT: p })).toThrow(/invalid PORT/);
    expect(() => renderPort({ PORT: "8091" })).toThrow(/reserved/);
  });
});

describe("renderConfig", () => {
  it("accepts the documented env; writes need the API key by default", () => {
    const c = renderConfig(ENV);
    expect(c).toMatchObject({ port: 10000, codeHash: COMMIT, rpcHost: "devnet.example-rpc.com", secretsDir: "/etc/secrets", requireApiKeyForWrites: true });
    expect(renderConfig({ ...ENV, ENCLAVE_WRITE_REQUIRES_API_KEY: "0" }).requireApiKeyForWrites).toBe(false);
  });

  it("uses the same minimum secret length as the enclave server", () => {
    expect(MIN_SECRET_LEN).toBe(MIN_TOKEN_LEN);
  });

  it("lists every missing variable", () => {
    expect(() => renderConfig({ RENDER_GIT_COMMIT: COMMIT })).toThrow(/RPC_URL, SAS_CREDENTIAL, SAS_SCHEMA, API_KEY, ENCLAVE_PUBLISH_TOKEN/);
  });

  it("refuses short or equal tokens, bad addresses, non-http and mainnet RPC", () => {
    expect(() => renderConfig({ ...ENV, API_KEY: "short" })).toThrow(/API_KEY must be at least/);
    expect(() => renderConfig({ ...ENV, ENCLAVE_PUBLISH_TOKEN: API_KEY })).toThrow(/must differ/);
    expect(() => renderConfig({ ...ENV, SAS_SCHEMA: "nope" })).toThrow(/SAS_SCHEMA is not a base58/);
    expect(() => renderConfig({ ...ENV, RPC_URL: "ftp://x.example" })).toThrow(/http\(s\)/);
    expect(() => renderConfig({ ...ENV, RPC_URL: "https://api.mainnet-beta.solana.com" })).toThrow(/mainnet/);
  });

  it("never puts a secret value in an error", () => {
    try {
      renderConfig({ ...ENV, RPC_URL: `wss://x.example/${RPC_KEY}` });
    } catch (e) {
      expect((e as Error).message).not.toContain(RPC_KEY);
    }
  });
});

describe("loadSecretFiles", () => {
  it("accepts private app keys and a complete dev PKI; reports the root fingerprint", () => {
    const f = fixture();
    const s = loadSecretFiles(f.secrets, f.assets);
    expect(s.appkeys.public).toBe(false);
    expect(s.rootFingerprint).toBe(fingerprintOf(f.pki.root.cert));
    expect(DEV_PKI_SECRETS).toContain("dev-pki-root.cert.pem");
    expect(DEV_PKI_SECRETS).toHaveLength(7);
  });

  it("refuses a missing app keys file", () => {
    const f = fixture({ noAppkeys: true });
    expect(() => loadSecretFiles(f.secrets, f.assets)).toThrow(/enclave-appkeys.json is missing/);
  });

  it("refuses the public upstream app keys", () => {
    const f = fixture();
    copyFileSync(join(f.assets, UPSTREAM_APPKEYS), join(f.secrets, APPKEYS_SECRET));
    expect(() => loadSecretFiles(f.secrets, f.assets)).toThrow(/refusing: .*PUBLIC upstream/);
  });

  it("refuses a missing PKI file and never generates one", () => {
    const f = fixture({ skipPki: ["root.cert.pem", "attestation.priv.pem"] });
    expect(() => loadSecretFiles(f.secrets, f.assets)).toThrow(/dev-pki-root.cert.pem, dev-pki-attestation.priv.pem/);
    expect(readdirSync(f.secrets).filter((n) => n.startsWith("dev-pki-"))).toHaveLength(5);
  });

  it("refuses a PKI whose files do not belong together", () => {
    const f = fixture();
    const other = join(tmp("pki2"), "p");
    loadOrCreateDevPki(other);
    copyFileSync(join(other, "pck-ca.cert.pem"), join(f.secrets, "dev-pki-pck-ca.cert.pem"));
    copyFileSync(join(other, "pck-ca.priv.pem"), join(f.secrets, "dev-pki-pck-ca.priv.pem"));
    expect(() => loadSecretFiles(f.secrets, f.assets)).toThrow(/dev-pki-pck-ca.cert.pem is not issued by dev-pki-root.cert.pem/);
    copyFileSync(join(other, "root.priv.pem"), join(f.secrets, "dev-pki-root.priv.pem"));
    expect(() => loadSecretFiles(f.secrets, f.assets)).toThrow(/does not match/);
  });
});

describe("simulator run dir and child env", () => {
  it("copies the upstream run files and the app keys (0600) and writes a unix-socket override", () => {
    const f = fixture();
    const run = tmp("run");
    const { socket } = prepareSimulatorRun(f.assets, join(f.secrets, APPKEYS_SECRET), run);
    expect(socket).toBe(join(run, "dstack.sock"));
    expect(readFileSync(join(run, "appkeys.json"))).toEqual(readFileSync(join(f.secrets, APPKEYS_SECRET)));
    expect(statSync(join(run, "appkeys.json")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(run, "override.toml"), "utf8")).toContain(`address = "unix:${run}/dstack.sock"`);
    for (const n of ["app-compose.json", "attestation.bin", "sys-config.json"]) expect(readFileSync(join(run, n), "utf8")).toBe(n);
  });

  it("fails when the image has no simulator", () => {
    const f = fixture();
    rmSync(join(f.assets, "dstack-simulator"));
    expect(() => prepareSimulatorRun(f.assets, join(f.secrets, APPKEYS_SECRET), tmp("run"))).toThrow(/dstack-simulator missing/);
  });

  it("enclave listens on 0.0.0.0:$PORT, talks to the in-container simulator + QE, gets no secret file paths", () => {
    const e = enclaveChildEnv(renderConfig({ ...ENV, PORT: "12345", RENDER_SECRETS_DIR: "/etc/secrets" }), "/tmp/x/dstack.sock");
    expect(e).toMatchObject({
      ENCLAVE_HOST: "0.0.0.0",
      ENCLAVE_PORT: "12345",
      INQUEST_CODE_HASH: COMMIT,
      DSTACK_SIMULATOR_ENDPOINT: "/tmp/x/dstack.sock",
      ENCLAVE_QE_URL: "http://127.0.0.1:8091",
      ENCLAVE_WRITE_REQUIRES_API_KEY: "1",
      API_KEY,
    });
    expect(JSON.stringify(e)).not.toContain("/etc/secrets");
  });
});

describe("redaction", () => {
  it("removes API keys, tokens and RPC URL secrets; keeps the host", () => {
    const c = renderConfig(ENV);
    const r = redactor(c.secrets);
    const line = `rpc ${RPC_URL} key=${API_KEY} bearer ${TOKEN} raw ${RPC_KEY}`;
    const out = r(line);
    for (const s of [API_KEY, TOKEN, RPC_KEY]) expect(out).not.toContain(s);
    expect(out).toContain("[redacted]");
    expect(rpcHost(RPC_URL)).toBe("devnet.example-rpc.com");
    expect(r("nothing secret here")).toBe("nothing secret here");
  });
});

describe("bin/render.ts", () => {
  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, ["--import", "tsx", "src/bin/render.ts"], {
      cwd: ENCLAVE_DIR,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", INQUEST_CODE_HASH_FILE: "/nonexistent", ...env },
      timeout: 30_000,
    });

  it("exits 78 before starting anything when a secret file is missing, without printing secrets", () => {
    const f = fixture({ skipPki: ["pck.priv.pem"] });
    const r = run({ ...ENV, RENDER_SECRETS_DIR: f.secrets, DSTACK_SIM_ASSETS: f.assets });
    expect(r.status).toBe(78);
    expect(r.stderr).toMatch(/dev-pki-pck.priv.pem/);
    const all = r.stdout + r.stderr;
    for (const s of [API_KEY, TOKEN, RPC_KEY]) expect(all).not.toContain(s);
  });

  it("exits 78 on missing env", () => {
    const r = run({ RENDER_GIT_COMMIT: COMMIT });
    expect(r.status).toBe(78);
    expect(r.stderr).toMatch(/missing environment variables: RPC_URL/);
  });

  it("exits 78 on the public app keys", () => {
    const f = fixture();
    copyFileSync(join(f.assets, UPSTREAM_APPKEYS), join(f.secrets, APPKEYS_SECRET));
    const r = run({ ...ENV, RENDER_SECRETS_DIR: f.secrets, DSTACK_SIM_ASSETS: f.assets });
    expect(r.status).toBe(78);
    expect(r.stderr).toMatch(/PUBLIC upstream/);
  });

  it("logs the RPC host only, then stops (non-zero) when the simulator cannot run", () => {
    const f = fixture(); // dstack-simulator is a text file: spawn fails
    const r = run({ ...ENV, RENDER_SECRETS_DIR: f.secrets, DSTACK_SIM_ASSETS: f.assets, PORT: "10999" });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain('"rpc_host":"devnet.example-rpc.com"');
    const all = r.stdout + r.stderr;
    for (const s of [API_KEY, TOKEN, RPC_KEY, RPC_URL]) expect(all).not.toContain(s);
  });
});

describe("Dockerfile.render", () => {
  const docker = readFileSync(new URL("../Dockerfile.render", import.meta.url), "utf8");
  const sim = readFileSync(new URL("../scripts/simulator.sh", import.meta.url), "utf8");

  it("builds the simulator at the rev simulator.sh pins", () => {
    const pinned = /^DSTACK_REV="([0-9a-f]{40})"/m.exec(sim)?.[1];
    expect(pinned).toBeDefined();
    expect(/^ARG DSTACK_REV=([0-9a-f]{40})$/m.exec(docker)?.[1]).toBe(pinned);
  });

  it("never copies the build-context root (Render drops secret files there) or app keys", () => {
    for (const line of docker.split("\n").filter((l) => /^COPY\b/.test(l) && !l.includes("--from="))) {
      expect(line).not.toMatch(/^COPY\s+(\.|\*|\.\/)\s/);
      expect(line).not.toMatch(/appkeys|dev-pki|secrets/);
    }
    expect(docker).toMatch(/CMD \["node", "--import", "tsx", "src\/bin\/render.ts"\]/);
  });
});
