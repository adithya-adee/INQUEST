import { describe, expect, it } from "vitest";
import { chainSettings, enclaveSettings, explorerQuery, serverEnv, webConfig } from "@/lib/server/config";

// A stack env file as local:up or devnet:setup writes it (made-up values, no secrets).
const file = (rpc: string) =>
  [
    `RPC_URL=${rpc}`,
    "SAS_CREDENTIAL=11111111111111111111111111111111",
    "SAS_SCHEMA=11111111111111111111111111111111",
    "GATE_PROGRAM_ID=J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG",
    "ENCLAVE_URL=http://127.0.0.1:8787",
    "ENCLAVE_PUBLISH_TOKEN='placeholder-token-1234'",
    "EVIDENCE_API_URL=http://127.0.0.1:8787",
  ].join("\n");

describe("INQUEST_ENV_FILE for either stack", () => {
  it.each([
    ["../.localnet/env", "http://127.0.0.1:8899", "localnet", "cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A8899"],
    ["../.devnet/env", "https://api.devnet.solana.com", "devnet", "cluster=devnet"],
  ])("%s: settings come from the file, Explorer links match the cluster", (path, rpc, cluster, query) => {
    const env = serverEnv({ INQUEST_ENV_FILE: path, CHAIN_MODE: "chain", PUBLISH_MODE: "enclave", RPC_URL: "http://ignored" }, () => file(rpc));
    expect(webConfig(env)).toMatchObject({ chain: "chain", publish: "enclave", evidenceApiUrl: "http://127.0.0.1:8787" });
    expect(chainSettings(env)).toMatchObject({ rpcUrl: rpc, cluster, gate: "J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG" });
    expect(enclaveSettings(env)).toEqual({ url: "http://127.0.0.1:8787", token: "placeholder-token-1234" });
    expect(explorerQuery(env)).toBe(query);
  });
});
