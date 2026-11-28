// inquest-enclave: derive the TEE key, fetch the quote, serve the HTTP API.
// Env: INQUEST_CODE_HASH (required), [DSTACK_SIMULATOR_ENDPOINT], [ENCLAVE_PORT=8787],
//      [ENCLAVE_HOST=127.0.0.1], ENCLAVE_PUBLISH_TOKEN (bearer for /publish; unset = disabled), [ENCLAVE_QE_URL] (local Quoting Service; defaults to
//      http://127.0.0.1:8091 with the simulator, "none" to disable), plus the publisher env for /publish:
//      EVIDENCE_API_URL, API_KEY, RPC_URL, [RPC_WS_URL], SAS_CREDENTIAL, SAS_SCHEMA, [GATE_PROGRAM_ID].
import { DstackClientV0 } from "@phala/dstack-sdk";
import { createIdentity } from "../identity.js";
import { httpQuoteSigner, qeUrlFromEnv } from "../qe-client.js";
import { publisherFromEnv, type PublishFn } from "../publish.js";
import { createEnclaveServer, portFromEnv, publishTokenFromEnv } from "../server.js";

const codeHash = process.env.INQUEST_CODE_HASH?.trim() ?? "";
const qeUrl = qeUrlFromEnv();
const identity = await createIdentity(new DstackClientV0(), codeHash, {
  qe: qeUrl ? httpQuoteSigner(qeUrl) : undefined,
});

let publish: PublishFn;
try {
  publish = publisherFromEnv(identity.signer);
} catch (e) {
  const msg = `publisher not configured: ${(e as Error).message}`;
  console.error(`inquest-enclave: ${msg}`);
  publish = async (pack_id) => ({ pack_id, action: "error", signatures: [], error: msg });
}

const publishToken = publishTokenFromEnv();
if (!publishToken) console.error("inquest-enclave: ENCLAVE_PUBLISH_TOKEN not set; POST /publish is disabled (503)");

const port = portFromEnv();
const host = process.env.ENCLAVE_HOST?.trim() || "127.0.0.1";
createEnclaveServer({ attestation: identity.attestation, publish, publishToken }).listen(port, host, () => {
  const a = identity.attestation;
  console.log(
    JSON.stringify({ msg: "inquest-enclave ready", host, port, pubkey: a.pubkey, code_hash: a.code_hash, quoting_service: qeUrl ?? "dstack", trust_root_fingerprint: a.trust_root_fingerprint, measurement_hex: a.measurement_hex }),
  );
});
