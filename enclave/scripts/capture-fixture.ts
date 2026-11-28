// Capture a quote from the running dstack simulator into
// enclave/test/fixtures/sim-quote.json (public data: no key material).
//   DSTACK_SIMULATOR_ENDPOINT=http://127.0.0.1:8090 pnpm --filter @inquest/enclave capture-fixture
import { writeFileSync } from "node:fs";
import { DstackClientV0 } from "@phala/dstack-sdk";
import { createIdentity } from "../src/identity.js";

const CODE_HASH = "bd8e8f51fe1ec51689120973243395cb18ca53bf";
if (!process.env.DSTACK_SIMULATOR_ENDPOINT) throw new Error("set DSTACK_SIMULATOR_ENDPOINT");
const client = new DstackClientV0();
const id = await createIdentity(client, CODE_HASH);
const version = await client.version();
const out = new URL("../test/fixtures/sim-quote.json", import.meta.url);
writeFileSync(
  out,
  JSON.stringify({ source: `dstack-simulator ${version.version} (${version.rev})`, ...id.attestation }, null, 2) + "\n",
);
console.log(`wrote ${out.pathname} (pubkey ${id.attestation.pubkey})`);
