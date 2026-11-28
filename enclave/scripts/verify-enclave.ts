// verify-enclave: auditor + admin tool for the INQUEST enclave.
//
//   ENCLAVE_TRUST_ROOTS=<root.pem>[:<more.pem>] tsx enclave/scripts/verify-enclave.ts [--url http://127.0.0.1:8787]
//   ... --send --rpc http://127.0.0.1:8899 [--gate <program id>] [--expires-days 30]
//
// Fetches GET /attestation and verifies, from the quote bytes alone:
//   quote signature (attestation key) → QE report (PCK leaf) → PCK chain → a
//   root from ENCLAVE_TRUST_ROOTS (or --trust-roots), the pubkey/code_hash
//   binding in report_data, measurement = RTMR3 and doc_hash = SHA-256(quote).
// Any failed check exits non-zero. With --send, the admin (ADMIN_KEYPAIR =
// path to a Solana CLI key file, read at runtime only) sends register_enclave +
// set_enclave_policy(1, measurement) in one transaction. Refuses mainnet.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { address, createSolanaRpc } from "@solana/kit";
import { assertNotMainnet, createRpcChainClient, loadKeypairFromEnv, toHex } from "@inquest/publisher";
import {
  assertIdlDiscriminators,
  enclavePda,
  registerEnclaveIx,
  setEnclavePolicyIx,
  trustRootsFromPaths,
  verifyAttestation,
  type Attestation,
} from "../src/index.js";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const IDL = new URL("../../idl/inquest_gate.json", import.meta.url);

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      url: { type: "string", default: "http://127.0.0.1:8787" },
      "trust-roots": { type: "string" },
      send: { type: "boolean", default: false },
      rpc: { type: "string" },
      gate: { type: "string" },
      "expires-days": { type: "string", default: "30" },
    },
    strict: true,
  });

  const rootsSpec = values["trust-roots"] ?? process.env.ENCLAVE_TRUST_ROOTS?.trim();
  if (!rootsSpec) {
    console.error("verify-enclave: no trust roots; set ENCLAVE_TRUST_ROOTS (or --trust-roots) to PEM file path(s)");
    return 2;
  }
  const trustRoots = trustRootsFromPaths(rootsSpec);

  const res = await fetch(new URL("/attestation", values.url), { redirect: "error" });
  if (!res.ok) throw new Error(`GET /attestation returned ${res.status}`);
  const att = (await res.json()) as Attestation;
  const v = verifyAttestation(att, { trustRoots });

  console.log(`enclave ${values.url}`);
  console.log(`  pubkey     ${att.pubkey}`);
  console.log(`  code_hash  ${att.code_hash}`);
  for (const c of v.checks) console.log(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.detail && (!c.ok || c.name.startsWith("PCK")) ? ` (${c.detail})` : ""}`);
  if (v.trustRoot) {
    console.log(`  trust root: ${v.trustRoot.name} (${v.trustRoot.fingerprint})`);
  } else {
    console.log(`  trust root: none of the ${trustRoots.length} configured root(s)`);
  }
  if (v.quote) {
    console.log(`  MRTD   ${toHex(v.quote.mrTd)}`);
    v.quote.rtmr.forEach((r, i) => console.log(`  RTMR${i}  ${toHex(r)}`));
  }
  console.log("  scope: chain, signatures and binding only; TCB status, CRLs and QE identity are not checked here");
  if (!v.ok || !v.measurement || !v.docHash) {
    console.log("RESULT: FAIL");
    return 1;
  }
  console.log("RESULT: PASS");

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
        trust_root: { name: v.trustRoot!.name, fingerprint: v.trustRoot!.fingerprint },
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
