// .localnet/env contents for both modes of the local stack.
//
// Default mode: the external evidence API (evidence-api/) holds packs and the
//   local publisher key signs.
// Enclave mode (ENCLAVE_URL): the enclave runs the evidence pipeline itself
//   over sealed storage and signs; EVIDENCE_API_URL points at the enclave, so
//   uploads, /run, /report and /proof (inquest-cli proof) all go there, and
//   no external evidence API (or PACK_SECRET_KEY) exists.
import { randomBytes } from "node:crypto";
import type { EnvMap } from "./env-file.js";

/** Report-producing paths (evidence-api/src/config.ts CODE_PATHS); enclave mode adds enclave/. */
export const CODE_PATHS = ["evidence-api", "packages/core", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"];
export const codePathsFor = (enclave: boolean): string[] => (enclave ? [...CODE_PATHS, "enclave"] : CODE_PATHS);

export interface StackEnvInput {
  rpcUrl: string;
  sasProgramId: string;
  gateProgramId: string;
  credential: string;
  schema: string;
  config: string;
  keys: { ADMIN_KEYPAIR: string; PUBLISHER_KEYPAIR: string; CALLER_KEYPAIR: string };
  codeHash: string;
  /** External evidence API URL (default mode). */
  apiUrl: string;
  enclave?: { url: string; pubkey: string; record: string; dataDir: string };
  random?: (n: number) => Buffer;
}

export function stackEnv(i: StackEnvInput): EnvMap {
  const rnd = i.random ?? randomBytes;
  const base: EnvMap = {
    RPC_URL: i.rpcUrl,
    SAS_PROGRAM_ID: i.sasProgramId,
    GATE_PROGRAM_ID: i.gateProgramId,
    SAS_CREDENTIAL: i.credential,
    SAS_SCHEMA: i.schema,
    GATE_CONFIG: i.config,
    ...i.keys,
    API_KEY: rnd(24).toString("hex"),
    INQUEST_CODE_HASH: i.codeHash,
  };
  if (!i.enclave) {
    return {
      ...base,
      PACK_SECRET_KEY: rnd(32).toString("hex"),
      EVIDENCE_API_URL: i.apiUrl,
      INQUEST_SIGNER: "local",
    };
  }
  return {
    ...base,
    // The enclave serves the evidence API routes itself.
    EVIDENCE_API_URL: i.enclave.url,
    INQUEST_SIGNER: "enclave",
    ENCLAVE_URL: i.enclave.url,
    ENCLAVE_PUBKEY: i.enclave.pubkey,
    ENCLAVE_RECORD: i.enclave.record,
    // Read by the enclave at startup: bearer for POST /publish, and where its sealed packs live.
    ENCLAVE_PUBLISH_TOKEN: rnd(24).toString("hex"),
    ENCLAVE_DATA_DIR: i.enclave.dataDir,
  };
}
