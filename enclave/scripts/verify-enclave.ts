// verify-enclave: auditor + admin tool for the INQUEST enclave.
//
//   ENCLAVE_TRUST_ROOTS=<root.pem>[:<more.pem>] tsx enclave/scripts/verify-enclave.ts [--url http://127.0.0.1:8787]
//     [--qe-identity dev,intel|<mrsigner>:<isvprodid>] [--expect-mrtd <hex>] [--expect-rtmr0|1|2 <hex>]
//     [--expect-rtmr3 <hex>] [--expect-compose-hash <hex>]
// --send requires a code pin (--expect-rtmr3 and/or --expect-compose-hash):
// without one the cryptographic checks can pass but nothing ties the key to OUR code.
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
  joinUrl,
  parseQeIdentities,
  setEnclavePolicyIx,
  trustRootsFromPaths,
  verifyAttestation,
  type Attestation,
} from "../src/index.js";
import { forceHttp1 } from "@inquest/publisher/http1";

// Before any RPC client: Node 26's fetch would otherwise use HTTP/2 (see http1.ts).
forceHttp1();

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
      "qe-identity": { type: "string" },
      "expect-mrtd": { type: "string" },
      "expect-rtmr0": { type: "string" },
      "expect-rtmr1": { type: "string" },
      "expect-rtmr2": { type: "string" },
      "expect-rtmr3": { type: "string" },
      "expect-compose-hash": { type: "string" },
    },
    strict: true,
  });

  const rootsSpec = values["trust-roots"] ?? process.env.ENCLAVE_TRUST_ROOTS?.trim();
  if (!rootsSpec) {
    console.error("verify-enclave: no trust roots; set ENCLAVE_TRUST_ROOTS (or --trust-roots) to PEM file path(s)");
    return 2;
  }
  const trustRoots = trustRootsFromPaths(rootsSpec);

  const qeSpec = values["qe-identity"] ?? process.env.ENCLAVE_QE_IDENTITIES?.trim();
  const qeIdentities = qeSpec ? parseQeIdentities(qeSpec) : undefined;
  const pinArg = (flag: "expect-mrtd" | "expect-rtmr0" | "expect-rtmr1" | "expect-rtmr2" | "expect-rtmr3" | "expect-compose-hash") => {
    const v = values[flag]?.trim().toLowerCase().replace(/^0x/, "");
    const bytes = flag === "expect-compose-hash" ? 32 : 48;
    if (v !== undefined && !new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(v)) throw new Error(`--${flag} must be ${bytes} bytes of hex`);
    return v;
  };
  const expect = {
    mrtd: pinArg("expect-mrtd"),
    rtmr0: pinArg("expect-rtmr0"),
    rtmr1: pinArg("expect-rtmr1"),
    rtmr2: pinArg("expect-rtmr2"),
    rtmr3: pinArg("expect-rtmr3"),
    composeHash: pinArg("expect-compose-hash"),
  };

  const res = await fetch(joinUrl(values.url, "/attestation"), { redirect: "error" });
  if (!res.ok) throw new Error(`GET /attestation returned ${res.status}`);
  const att = (await res.json()) as Attestation;
  const v = verifyAttestation(att, { trustRoots, expect, ...(qeIdentities ? { qeIdentities } : {}) });

  console.log(`enclave ${values.url}`);
  console.log(`  pubkey     ${att.pubkey}`);
  console.log(`  code_hash  ${att.code_hash}`);
  const showDetail = (n: string) => n.startsWith("PCK") || n.startsWith("QE identity") || n.startsWith("chain ends");
  for (const c of v.checks) console.log(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.detail && (!c.ok || showDetail(c.name)) ? ` (${c.detail})` : ""}`);
  if (v.trustRoot) {
    console.log(`  trust root: ${v.trustRoot.name} (${v.trustRoot.fingerprint})`);
  } else {
    console.log(`  trust root: none of the ${trustRoots.length} configured root(s)`);
  }
  for (const r of v.registers ?? []) {
    const state = r.expected === undefined ? "not pinned" : r.expected === r.hex ? "pinned ✓" : "pinned ✗";
    const pin = r.name === "RTMR3" ? `gate measurement, ${state}` : state;
    console.log(`  ${r.name.padEnd(5)}  ${r.hex}  (${pin})`);
  }
  console.log("  scope: chain, QE identity, signatures and binding; TCB status and CRLs are not checked here");
  if (!v.ok || !v.measurement || !v.docHash) {
    console.log("RESULT: FAIL");
    return 1;
  }
  if (v.composeHash) {
    const state = expect.composeHash === undefined ? "not pinned" : "pinned ✓";
    console.log(`  compose-hash  ${v.composeHash}  (${state})`);
  }
  if (!v.codePinned) {
    console.log("RESULT: PASS (cryptographic checks only; code measurement NOT pinned)");
    if (values.send) {
      console.error(
        "verify-enclave: refusing --send: the code measurement is not pinned. Pass --expect-rtmr3 <hex> and/or " +
          "--expect-compose-hash <sha256 of the deployed compose> so the registered key is tied to the code you reviewed.",
      );
      return 3;
    }
  } else {
    console.log("RESULT: PASS");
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
