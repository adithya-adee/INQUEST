import { describe, expect, it } from "vitest";
import { CODE_PATHS, codePathsFor, stackEnv, type StackEnvInput } from "../local/stack-env.js";

let n = 0;
const fake = (len: number) => Buffer.alloc(len, ++n);
const input: StackEnvInput = {
  rpcUrl: "http://127.0.0.1:8899",
  sasProgramId: "sas",
  gateProgramId: "gate",
  credential: "cred",
  schema: "schema",
  config: "config",
  keys: { ADMIN_KEYPAIR: "/k/admin.json", PUBLISHER_KEYPAIR: "/k/publisher.json", CALLER_KEYPAIR: "/k/caller.json" },
  codeHash: "ab".repeat(20),
  apiUrl: "http://127.0.0.1:8000",
  random: fake,
};

describe("stackEnv", () => {
  it("default mode: external evidence API with PACK_SECRET_KEY, no enclave keys (unchanged)", () => {
    const e = stackEnv(input);
    expect(e.EVIDENCE_API_URL).toBe("http://127.0.0.1:8000");
    expect(e.PACK_SECRET_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(e.API_KEY).toMatch(/^[0-9a-f]{48}$/);
    expect(e.INQUEST_SIGNER).toBe("local");
    expect(Object.keys(e).filter((k) => k.startsWith("ENCLAVE_"))).toEqual([]);
  });

  it("enclave mode: the enclave is the evidence API; sealed data dir and publish token, no PACK_SECRET_KEY", () => {
    const e = stackEnv({ ...input, enclave: { url: "http://127.0.0.1:8787", pubkey: "PUB", record: "REC", dataDir: "/x/enclave-data" } });
    expect(e.EVIDENCE_API_URL).toBe("http://127.0.0.1:8787");
    expect(e.ENCLAVE_URL).toBe("http://127.0.0.1:8787");
    expect(e.ENCLAVE_DATA_DIR).toBe("/x/enclave-data");
    expect(e.ENCLAVE_PUBLISH_TOKEN).toMatch(/^[0-9a-f]{48}$/);
    expect(e.ENCLAVE_PUBKEY).toBe("PUB");
    expect(e.ENCLAVE_RECORD).toBe("REC");
    expect(e.API_KEY).toMatch(/^[0-9a-f]{48}$/);
    expect(e.INQUEST_SIGNER).toBe("enclave");
    expect(e.PACK_SECRET_KEY).toBeUndefined();
  });

  it("enclave mode also guards enclave/ for uncommitted report-producing code", () => {
    expect(codePathsFor(false)).toEqual(CODE_PATHS);
    expect(codePathsFor(true)).toEqual([...CODE_PATHS, "enclave"]);
  });
});

describe("assertRequiredEnv per mode", () => {
  it("default mode still requires PACK_SECRET_KEY", async () => {
    const { REQUIRED_ENV_KEYS, assertRequiredEnv } = await import("../local/env-file.js");
    const env = Object.fromEntries(REQUIRED_ENV_KEYS.map((k) => [k, "v"]));
    expect(() => assertRequiredEnv(env)).not.toThrow();
    delete env.PACK_SECRET_KEY;
    expect(() => assertRequiredEnv(env)).toThrow(/missing PACK_SECRET_KEY/);
  });

  it("enclave mode does not need PACK_SECRET_KEY but needs the enclave keys", async () => {
    const { assertRequiredEnv } = await import("../local/env-file.js");
    const e = stackEnv({ ...input, enclave: { url: "http://127.0.0.1:8787", pubkey: "PUB", record: "REC", dataDir: "/d" } });
    expect(() => assertRequiredEnv(e)).not.toThrow();
    const noToken = { ...e };
    delete noToken.ENCLAVE_PUBLISH_TOKEN;
    expect(() => assertRequiredEnv(noToken)).toThrow(/missing ENCLAVE_PUBLISH_TOKEN/);
  });
});
