// Real dstack simulator round trip. Runs only when DSTACK_SIMULATOR_ENDPOINT
// is set (enclave/scripts/simulator.sh start prints the export line).
import { describe, expect, it } from "vitest";
import { DstackClientV0 } from "@phala/dstack-sdk";
import { createIdentity, verifyAttestation } from "../src/index.js";
import { CODE_HASH } from "./helpers.js";

describe.skipIf(!process.env.DSTACK_SIMULATOR_ENDPOINT)("dstack simulator (live)", () => {
  it("derives a stable key, binds it in a quote, and the auditor check passes", async () => {
    const client = new DstackClientV0();
    expect(await client.isReachable()).toBe(true);
    const a = await createIdentity(client, CODE_HASH);
    const b = await createIdentity(client, CODE_HASH);
    expect(a.signer.address).toBe(b.signer.address);

    const v = verifyAttestation(a.attestation);
    expect(v.pubkey).toBe(a.signer.address);
    expect(v.measurement).toHaveLength(48);
    expect(v.signatureValid).toBe(false); // simulator: not hardware-signed

    const other = await createIdentity(client, "0".repeat(40));
    expect(other.attestation.report_data_hex).not.toBe(a.attestation.report_data_hex);
  });
});
