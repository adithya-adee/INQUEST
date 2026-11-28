// Live local TEE environment: dstack simulator + local Quoting Service.
// Runs only when DSTACK_SIMULATOR_ENDPOINT is set (enclave/scripts/simulator.sh
// start brings both up and prints the export line).
import { describe, expect, it } from "vitest";
import { DstackClientV0 } from "@phala/dstack-sdk";
import { createIdentity, httpQuoteSigner, joinUrl, loadTrustRoots, qeUrlFromEnv, verifyAttestation } from "../src/index.js";
import { CODE_HASH } from "./helpers.js";

describe.skipIf(!process.env.DSTACK_SIMULATOR_ENDPOINT)("local TEE environment (live)", () => {
  it("derives a stable key, gets a QE-signed quote, and every check passes against the dev root", async () => {
    const qeUrl = qeUrlFromEnv()!;
    const root = (await (await fetch(joinUrl(qeUrl, "/root"))).json()) as { pem: string; fingerprint: string };
    const trustRoots = loadTrustRoots(root.pem);

    const client = new DstackClientV0();
    expect(await client.isReachable()).toBe(true);
    const qe = httpQuoteSigner(qeUrl);
    const a = await createIdentity(client, CODE_HASH, { qe });
    const b = await createIdentity(client, CODE_HASH, { qe });
    expect(a.signer.address).toBe(b.signer.address);
    expect(a.attestation.trust_root_fingerprint).toBe(root.fingerprint);

    const v = verifyAttestation(a.attestation, { trustRoots });
    expect(v.checks.filter((c) => !c.ok)).toEqual([]);
    expect(v.trustRoot?.fingerprint).toBe(root.fingerprint);

    const other = await createIdentity(client, "0".repeat(40), { qe });
    expect(other.attestation.report_data_hex).not.toBe(a.attestation.report_data_hex);
  });
});
