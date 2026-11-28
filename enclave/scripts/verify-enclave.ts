// verify-enclave: auditor + admin tool for the INQUEST enclave.
//
//   tsx enclave/scripts/verify-enclave.ts [--url http://127.0.0.1:8787] [--expires-days 30]
//   tsx enclave/scripts/verify-enclave.ts --send --rpc http://127.0.0.1:8899 [--gate <program id>]
//
// Fetches GET /attestation, parses the TDX quote, checks report_data binds the
// returned pubkey and code_hash, and prints the register_enclave arguments.
// With --send, the admin (ADMIN_KEYPAIR = path to a Solana CLI key file, read
// at runtime only) sends register_enclave + set_enclave_policy(1, measurement)
// in one transaction. Refuses mainnet.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { address, createSolanaRpc } from "@solana/kit";
import { assertNotMainnet, createRpcChainClient, loadKeypairFromEnv, toHex } from "@inquest/publisher";
import {
  assertIdlDiscriminators,
  enclavePda,
  registerEnclaveIx,
  setEnclavePolicyIx,
  verifyAttestation,
  type Attestation,
} from "../src/index.js";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const IDL = new URL("../../idl/inquest_gate.json", import.meta.url);

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      url: { type: "string", default: "http://127.0.0.1:8787" },
      send: { type: "boolean", default: false },
      rpc: { type: "string" },
      gate: { type: "string" },
      "expires-days": { type: "string", default: "30" },
    },
    strict: true,
  });

  const res = await fetch(new URL("/attestation", values.url), { redirect: "error" });
  if (!res.ok) throw new Error(`GET /attestation returned ${res.status}`);
  const att = (await res.json()) as Attestation;
  const v = verifyAttestation(att);

  console.log("OK  quote parses as TDX v4 (ECDSA P-256)");
  console.log("OK  report_data == SHA-512(\"inquest:enclave:v1\" || pubkey || code_hash)");
  console.log("OK  measurement == RTMR3, doc_hash == SHA-256(quote)");
  console.log(`    MRTD   ${toHex(v.quote.mrTd)}`);
  v.quote.rtmr.forEach((r, i) => console.log(`    RTMR${i}  ${toHex(r)}`));
  if (v.signatureValid) {
    console.log("OK  quote ECDSA signature valid against its embedded attestation key");
    console.log("!!  QE report and PCK chain to Intel root NOT checked here: verify the full quote at");
    console.log("    Phala's trust center / https://proof.t16z.com (dcap-qvl) before registering.");
  } else {
    console.log("");
    console.log("!!!!!!!! SIMULATED QUOTE — not hardware-verified !!!!!!!!");
    console.log("    The quote signature does not verify (simulator replays a fixture and patches report_data).");
    console.log("    Real verification: Phala trust center / https://proof.t16z.com (full DCAP chain).");
    console.log("");
  }

  const days = Number(values["expires-days"]);
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error("--expires-days must be an integer 1..365");
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + days * 86_400);
  const gate = values.gate ? address(values.gate) : undefined;
  const pubkey = address(v.pubkey);

  console.log(
    JSON.stringify(
      {
        register_enclave: {
          pubkey: v.pubkey,
          platform: 5,
          measurement_hex: toHex(v.measurement),
          doc_hash_hex: toHex(v.docHash),
          expires_at: expiresAt.toString(),
          enclave_pda: await enclavePda(pubkey, gate),
        },
        set_enclave_policy: { mode: 1, measurement_hex: toHex(v.measurement) },
        code_hash: v.codeHash,
        hardware_verified: false,
      },
      null,
      2,
    ),
  );

  if (!values.send) return 0;
  if (!values.rpc) throw new Error("--send requires --rpc <url>");
  assertNotMainnet(values.rpc);
  const genesis = await createSolanaRpc(values.rpc).getGenesisHash().send();
  if (genesis === MAINNET_GENESIS) throw new Error("refusing mainnet (genesis hash)");
  assertIdlDiscriminators(JSON.parse(readFileSync(IDL, "utf8")));

  const admin = await loadKeypairFromEnv("ADMIN_KEYPAIR");
  const ixs = [
    await registerEnclaveIx({
      admin: admin.address,
      pubkey,
      platform: 5,
      measurement: v.measurement,
      docHash: v.docHash,
      expiresAt,
      ...(gate ? { gate } : {}),
    }),
    await setEnclavePolicyIx({ admin: admin.address, mode: 1, measurement: v.measurement, ...(gate ? { gate } : {}) }),
  ];
  const chain = createRpcChainClient({ rpcUrl: values.rpc, payer: admin });
  const sig = await chain.send(ixs);
  console.log(JSON.stringify({ action: "register_enclave+set_enclave_policy", signatures: [sig] }));
  return 0;
}

try {
  process.exitCode = await main();
} catch (e) {
  console.error(`verify-enclave: ${(e as Error).message}`);
  process.exitCode = 1;
}
