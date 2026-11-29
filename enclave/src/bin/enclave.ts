// inquest-enclave: derive the TEE keys, fetch the quote, and serve the evidence
// pipeline (sealed storage) plus /attestation and /publish on one port.
// Env:
//   INQUEST_CODE_HASH (required, 40 hex)      code_hash in reports and in the quote binding
//   API_KEY                                    x-api-key for GET /packs/{id}/report and /proof
//                                              (unset: those routes always answer 401)
//   ENCLAVE_PUBLISH_TOKEN                      bearer for POST /publish (unset: 503)
//   [ENCLAVE_WRITE_REQUIRES_API_KEY=0]        1: POST /packs and /packs/{id}/run need API_KEY too
//   [ENCLAVE_DATA_DIR=/data]                   sealed pack storage (ciphertext only)
//   [ENCLAVE_PORT=8787] [ENCLAVE_HOST=127.0.0.1]
//   [DSTACK_SIMULATOR_ENDPOINT] [ENCLAVE_QE_URL] (local Quoting Service; defaults to
//                                              http://127.0.0.1:8091 with the simulator, "none" to disable)
//   publisher: RPC_URL, [RPC_WS_URL], SAS_CREDENTIAL, SAS_SCHEMA, [GATE_PROGRAM_ID]
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { DstackClientV0 } from "@phala/dstack-sdk";
import { AssetIndex, recordingPublish, sealedPersistence } from "../asset-index.js";
import { DstackSocketError, preflightDstackSocket } from "../dstack-socket.js";
import { createIdentity } from "../identity.js";
import { httpQuoteSigner, qeUrlFromEnv } from "../qe-client.js";
import { publisherFromEnv, storedReports, type PublishFn } from "../publish.js";
import { SealedPackStore, deriveStorageRoot } from "../sealed-store.js";
import { portFromEnv, publishTokenFromEnv } from "../server.js";
import { createEnclaveService } from "../service.js";
import { writeAuthFromEnv } from "../write-auth.js";
import { forceHttp1 } from "@inquest/publisher/http1";

// Before any RPC client: Node 26's fetch would otherwise use HTTP/2 (see http1.ts).
forceHttp1();

// Fail fast with a clear message if the dstack socket is missing or not
// usable by this (non-root) user, before the SDK turns it into EACCES.
try {
  preflightDstackSocket();
} catch (e) {
  if (!(e instanceof DstackSocketError)) throw e;
  console.error(`inquest-enclave: ${e.message}`);
  process.exit(78); // EX_CONFIG
}

const codeHash = process.env.INQUEST_CODE_HASH?.trim() ?? "";
const qeUrl = qeUrlFromEnv();
const dstack = new DstackClientV0();
const identity = await createIdentity(dstack, codeHash, {
  qe: qeUrl ? httpQuoteSigner(qeUrl) : undefined,
});

const dataDir = resolve(process.env.ENCLAVE_DATA_DIR?.trim() || "/data");
const storageRoot = await deriveStorageRoot(dstack);
const backend = new SealedPackStore(dataDir, storageRoot);
// Latest pack and last publish per asset, for a stateless web tier (asset-routes.ts).
const assets = await AssetIndex.open(sealedPersistence(dataDir, storageRoot));

let apiKey = process.env.API_KEY?.trim();
if (!apiKey) {
  console.error("inquest-enclave: API_KEY not set; GET /packs/{id}/report and /proof will answer 401");
  apiKey = randomBytes(32).toString("hex"); // never shown: nobody can authenticate
}

let publish: PublishFn;
try {
  publish = publisherFromEnv(identity.signer, storedReports(backend));
} catch (e) {
  const msg = `publisher not configured: ${(e as Error).message}`;
  console.error(`inquest-enclave: ${msg}`);
  publish = async (pack_id) => ({ pack_id, action: "error", signatures: [], error: msg });
}

publish = recordingPublish(publish, assets);

const publishToken = publishTokenFromEnv();
if (!publishToken) console.error("inquest-enclave: ENCLAVE_PUBLISH_TOKEN not set; POST /publish is disabled (503)");

const port = portFromEnv();
const host = process.env.ENCLAVE_HOST?.trim() || "127.0.0.1";
const requireApiKeyForWrites = writeAuthFromEnv();
const app = await createEnclaveService({
  attestation: identity.attestation,
  publish,
  publishToken,
  packs: { backend, apiKey, requireApiKeyForWrites, assets },
});
await app.listen({ port, host });
const a = identity.attestation;
console.log(
  JSON.stringify({
    msg: "inquest-enclave ready",
    host,
    port,
    pubkey: a.pubkey,
    code_hash: a.code_hash,
    data_dir: dataDir,
    writes_require_api_key: requireApiKeyForWrites,
    quoting_service: qeUrl ?? "dstack",
    trust_root_fingerprint: a.trust_root_fingerprint,
    measurement_hex: a.measurement_hex,
  }),
);
