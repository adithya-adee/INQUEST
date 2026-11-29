// inquest-cli derive --asset <id> [--admin <pubkey>]
// inquest-cli check  --asset <id> [--rpc <url>] [--simulate]
// inquest-cli proof  --pack <id> --record <id> (--root <hex> | --asset <id> [--rpc <url>])  (see proof-cmd.ts)
// Env: SAS_CREDENTIAL + SAS_SCHEMA (or --admin), RPC_URL, CALLER_KEYPAIR (fee payer), [GATE_PROGRAM_ID].
import { parseArgs } from "node:util";
import {
  address,
  createSolanaRpc,
  getBase64EncodedWireTransaction,
  type Address,
} from "@solana/kit";
import {
  GATE_PROGRAM_ID,
  configPda,
  createRpcChainClient,
  assertNotMainnet,
  buildSignedTransaction,
  credentialAddress,
  deriveWith,
  isValidAssetId,
  loadKeypairFromEnv,
  requireEnv,
  schemaAddress,
  type Derivation,
} from "@inquest/publisher";
import { describeGateError, requireVerifiedIx } from "../gate.js";
import { PROOF_USAGE, runProofCommand } from "../proof-cmd.js";
import { forceHttp1 } from "@inquest/publisher/http1";

// Before any RPC client: Node 26's fetch would otherwise use HTTP/2 (see http1.ts).
forceHttp1();

const USAGE = `usage: inquest-cli derive --asset <id> [--admin <pubkey>]
       inquest-cli check  --asset <id> [--admin <pubkey>] [--rpc <url>] [--simulate]
${PROOF_USAGE}`;

function print(obj: unknown): void {
  console.log(JSON.stringify(obj, null, 2));
}

async function resolve(assetId: string, admin: string | undefined, gate: Address): Promise<Derivation & { config: Address }> {
  let credential: Address;
  let schema: Address;
  if (admin) {
    credential = await credentialAddress(address(admin));
    schema = await schemaAddress(credential);
  } else {
    credential = address(requireEnv("SAS_CREDENTIAL"));
    schema = address(requireEnv("SAS_SCHEMA"));
  }
  return { ...(await deriveWith(assetId, credential, schema, gate)), config: await configPda(gate) };
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2).filter((a) => a !== "--");
  if (cmd === "proof") return runProofCommand(rest);
  const { values } = parseArgs({
    args: rest,
    strict: true,
    options: {
      asset: { type: "string" },
      admin: { type: "string" },
      rpc: { type: "string" },
      simulate: { type: "boolean" },
    },
  });
  const assetId = values.asset;
  if ((cmd !== "derive" && cmd !== "check") || !assetId) {
    console.error(USAGE);
    return 2;
  }
  if (!isValidAssetId(assetId)) {
    print({ asset_id: assetId, verified: false, error_code: 6009, error_name: "InvalidAssetId", message: "asset_id must be 1-64 bytes of [A-Z0-9-], starting and ending with [A-Z0-9]" });
    return 1;
  }
  const gateEnv = process.env.GATE_PROGRAM_ID?.trim();
  const gate = gateEnv ? address(gateEnv) : GATE_PROGRAM_ID;
  const d = await resolve(assetId, values.admin, gate);

  if (cmd === "derive") {
    print({ gate, ...d });
    return 0;
  }

  const rpcUrl = values.rpc ?? requireEnv("RPC_URL");
  assertNotMainnet(rpcUrl);
  const caller = await loadKeypairFromEnv("CALLER_KEYPAIR");
  const ix = requireVerifiedIx({ assetId, config: d.config, attestation: d.attestation, gate });
  const base = { asset_id: assetId, attestation: d.attestation, config: d.config };

  try {
    if (values.simulate) {
      const rpc = createSolanaRpc(rpcUrl);
      const { value: lifetime } = await rpc.getLatestBlockhash().send();
      const tx = await buildSignedTransaction([ix], caller, [], lifetime);
      const sim = await rpc
        .simulateTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", commitment: "confirmed" })
        .send();
      if (sim.value.err) {
        const failure = Object.assign(new Error(`simulation failed: ${JSON.stringify(sim.value.err, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))}`), {
          cause: sim.value.err,
          context: { logs: sim.value.logs ?? [] },
        });
        print({ ...base, ...describeGateError(failure) });
        return 1;
      }
      print({ ...base, verified: true, simulated: true });
      return 0;
    }
    const chain = createRpcChainClient({ rpcUrl, payer: caller });
    const signature = await chain.send([ix]);
    print({ ...base, verified: true, signature });
    return 0;
  } catch (e) {
    print({ ...base, ...describeGateError(e) });
    return 1;
  }
}

try {
  process.exitCode = await main();
} catch (e) {
  console.error(`${(e as Error).message}\n${USAGE}`);
  process.exitCode = 2;
}
