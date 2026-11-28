// inquest-dev-qe: local Quoting Service for the dstack simulator (development only).
// Env: [ENCLAVE_QE_HOST=127.0.0.1], [ENCLAVE_QE_PORT=8091], [ENCLAVE_DEV_PKI_DIR=<repo>/.dstack/dev-pki]
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { fingerprintOf } from "../dcap.js";
import { ROOT_CERT_FILE, loadOrCreateDevPki } from "./pki.js";
import { DEFAULT_QE_PORT, createQeServer } from "./server.js";

const dir = process.env.ENCLAVE_DEV_PKI_DIR?.trim() || fileURLToPath(new URL("../../../.dstack/dev-pki", import.meta.url));
const host = process.env.ENCLAVE_QE_HOST?.trim() || "127.0.0.1";
const port = Number(process.env.ENCLAVE_QE_PORT?.trim() || DEFAULT_QE_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`invalid ENCLAVE_QE_PORT`);

const { pki, created } = loadOrCreateDevPki(dir);
createQeServer(pki).listen(port, host, () => {
  console.log(
    JSON.stringify({
      msg: "inquest-dev-qe ready",
      host,
      port,
      pki_created: created,
      trust_root: join(dir, ROOT_CERT_FILE),
      fingerprint: fingerprintOf(pki.root.cert),
    }),
  );
});
