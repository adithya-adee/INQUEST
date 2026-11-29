// Running without files or a git checkout (Vercel): settings from the process env only, the state
// store choice, keypairs from *_JSON, the upload limit, the code_hash probe for Replay, and the
// runtime module URL the build gives evidence-api.
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getAddressFromPublicKey } from "@solana/kit";
import { precheck } from "@/components/console/DropZone";
import { keypairBytesFromJson, signerFromEnv } from "@/lib/server/chain/keys";
import { chainSettings, enclaveSettings, serverEnv, webConfig } from "@/lib/server/config";
import { gitProbe } from "@/lib/server/git";
import { UNZIP_MAX_BYTES, mbLimit, tooLargeMessage, uploadLimitBytes } from "@/lib/shared/upload";
import { runtimeModuleUrl } from "../next.config";

const MB = 1024 * 1024;

// The Vercel project's environment (made-up values, no secrets).
const VERCEL_ENV = {
  VERCEL: "1",
  CHAIN_MODE: "chain",
  PUBLISH_MODE: "enclave",
  RPC_URL: "https://api.devnet.solana.com",
  GATE_PROGRAM_ID: "J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG",
  SAS_CREDENTIAL: "11111111111111111111111111111111",
  SAS_SCHEMA: "11111111111111111111111111111111",
  ENCLAVE_URL: "https://inquest-enclave.example.com/",
  EVIDENCE_API_URL: "https://inquest-enclave.example.com",
  API_KEY: "placeholder-api-key",
  ENCLAVE_PUBLISH_TOKEN: "placeholder-token-1234",
};

describe("settings from the process env only (no INQUEST_ENV_FILE)", () => {
  it("reads every setting, and never touches the filesystem", () => {
    const env = serverEnv(VERCEL_ENV, () => {
      throw new Error("no file should be read");
    });
    expect(webConfig(env)).toMatchObject({ chain: "chain", publish: "enclave", state: "backend", evidenceApiUrl: "https://inquest-enclave.example.com", apiKey: "placeholder-api-key" });
    expect(chainSettings(env)).toMatchObject({ cluster: "devnet", credential: VERCEL_ENV.SAS_CREDENTIAL });
    expect(enclaveSettings(env)).toEqual({ url: "https://inquest-enclave.example.com", token: "placeholder-token-1234" });
  });

  it("a missing required setting is named", () => {
    expect(() => chainSettings({ ...VERCEL_ENV, SAS_SCHEMA: undefined })).toThrow(/needs SAS_SCHEMA/);
  });
});

describe("STATE_STORE", () => {
  it("defaults to backend when the enclave publishes and is the evidence API", () => {
    expect(webConfig(VERCEL_ENV).state).toBe("backend");
  });

  it("defaults to memory otherwise: simulated, direct publish, or a separate evidence API", () => {
    expect(webConfig({}).state).toBe("memory");
    expect(webConfig({ ...VERCEL_ENV, PUBLISH_MODE: "direct" }).state).toBe("memory");
    expect(webConfig({ ...VERCEL_ENV, EVIDENCE_API_URL: "http://127.0.0.1:8000" }).state).toBe("memory");
  });

  it("can be set explicitly", () => {
    expect(webConfig({ ...VERCEL_ENV, STATE_STORE: "memory" }).state).toBe("memory");
    expect(webConfig({ ...VERCEL_ENV, EVIDENCE_API_URL: "http://other", STATE_STORE: "backend" }).state).toBe("backend");
  });

  it("refuses an unknown value, and backend without the enclave publishing", () => {
    expect(() => webConfig({ STATE_STORE: "redis" })).toThrow(/STATE_STORE must be/);
    expect(() => webConfig({ STATE_STORE: "backend" })).toThrow(/needs PUBLISH_MODE=enclave/);
  });
});

describe("CALLER_KEYPAIR_JSON", () => {
  // A throwaway test key, derived here; never used on any cluster.
  const bytes = async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    return { all: [...pkcs8.slice(-32), ...pub], address: await getAddressFromPublicKey(pair.publicKey) };
  };

  it("loads the signer from the JSON array, and wins over the path", async () => {
    const k = await bytes();
    const signer = await signerFromEnv("CALLER_KEYPAIR", { CALLER_KEYPAIR_JSON: JSON.stringify(k.all), CALLER_KEYPAIR: "/nonexistent/caller.json" });
    expect(signer.address).toBe(k.address);
  });

  it("falls back to the file path when _JSON is unset or blank", async () => {
    await expect(signerFromEnv("CALLER_KEYPAIR", { CALLER_KEYPAIR_JSON: "  ", CALLER_KEYPAIR: "/nonexistent/caller.json" })).rejects.toThrow(/ENOENT/);
  });

  it("refuses a malformed value without echoing it", () => {
    const secretish = "[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32";
    for (const raw of [secretish, JSON.stringify(Array(63).fill(1)), JSON.stringify(Array(64).fill(256)), '{"key":1}']) {
      let msg = "";
      try {
        keypairBytesFromJson("CALLER_KEYPAIR", raw);
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).toMatch(/^CALLER_KEYPAIR_JSON /);
      expect(msg).not.toContain("1,2,3");
      expect(msg).not.toContain("256");
    }
  });
});

describe("upload limit", () => {
  it("is 4 MB on Vercel and 20 MB elsewhere, unless MAX_UPLOAD_MB says otherwise", () => {
    expect(uploadLimitBytes({ VERCEL: "1" })).toBe(4 * MB);
    expect(uploadLimitBytes({})).toBe(UNZIP_MAX_BYTES);
    expect(uploadLimitBytes({ VERCEL: "1", MAX_UPLOAD_MB: "2.5" })).toBe(2.5 * MB);
    expect(uploadLimitBytes({ MAX_UPLOAD_MB: "20" })).toBe(20 * MB);
  });

  it("refuses a limit above the unzip limit, zero, or not a number", () => {
    for (const v of ["21", "0", "-1", "4MB", "abc"]) expect(() => uploadLimitBytes({ MAX_UPLOAD_MB: v })).toThrow(/MAX_UPLOAD_MB/);
  });

  it("the copy states the limit that applies", () => {
    expect(mbLimit(4 * MB)).toBe("4 MB");
    expect(mbLimit(20 * MB)).toBe("20 MB");
    expect(tooLargeMessage(5 * MB, 4 * MB)).toBe("That zip is 5.0 MB. Packs can be up to 4 MB.");
  });

  it("the drop zone's pre-check uses the limit it is given", () => {
    const file = (size: number) => new File([new Uint8Array(size)], "pack.zip");
    expect(precheck(file(5 * MB), 4 * MB)).toBe("That zip is 5.0 MB. Packs can be up to 4 MB.");
    expect(precheck(file(3 * MB), 4 * MB)).toBeNull();
    expect(precheck(file(5 * MB))).toBeNull(); // 20 MB by default
  });
});

describe("code_hash probe for Replay", () => {
  const none = { head: () => null, dirty: () => null };
  const repo = { head: () => "a".repeat(40), dirty: () => [] as string[] };
  const SHA = "b".repeat(40);

  it("uses git when the repo is there", () => {
    expect(gitProbe(repo, { VERCEL: "1", VERCEL_GIT_COMMIT_SHA: SHA }).head()).toBe("a".repeat(40));
  });

  it("on Vercel without git, the deployment's commit stands in (a clean checkout)", () => {
    const p = gitProbe(none, { VERCEL: "1", VERCEL_GIT_COMMIT_SHA: SHA });
    expect(p.head()).toBe(SHA);
    expect(p.dirty()).toEqual([]);
  });

  it("off Vercel, or with no valid commit, stays unknown", () => {
    expect(gitProbe(none, { VERCEL_GIT_COMMIT_SHA: SHA }).head()).toBeNull();
    expect(gitProbe(none, { VERCEL: "1", VERCEL_GIT_COMMIT_SHA: "main" }).head()).toBeNull();
    expect(gitProbe(none, { VERCEL: "1" }).head()).toBeNull();
  });
});

describe("evidence-api's module URL in the server bundle", () => {
  const evaluate = (code: string, cwd: string) => new Function("process", `return ${code}`)({ cwd: () => cwd }) as string;
  const code = runtimeModuleUrl("/build/repo", "/build/repo/evidence-api/src/pdfsig.ts");

  it("follows the server's working directory, not the build machine's path", () => {
    expect(code).not.toContain("/build/repo");
    const url = evaluate(code, "/var/task/web");
    expect(url).toBe("file:///var/task/evidence-api/src/pdfsig.ts");
    // evidence-api's own computation then lands on the function's repo root.
    expect(fileURLToPath(new URL("../../", url))).toBe("/var/task/");
  });

  it("works from a local checkout too", () => {
    expect(evaluate(code, "/Users/me/INQUEST/web")).toBe("file:///Users/me/INQUEST/evidence-api/src/pdfsig.ts");
  });
});
