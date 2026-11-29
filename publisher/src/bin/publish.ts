// inquest-publish --pack <id>
// Env: EVIDENCE_API_URL, API_KEY, RPC_URL, [RPC_WS_URL], SAS_CREDENTIAL,
//      SAS_SCHEMA, PUBLISHER_KEYPAIR, [GATE_PROGRAM_ID].
// Prints exactly one JSON log line per run.
import { parseArgs } from "node:util";
import { address } from "@solana/kit";
import { fetchReport } from "../api.js";
import { createRpcChainClient } from "../chain.js";
import { loadKeypairFromEnv, requireEnv } from "../keys.js";
import { reconcile } from "../reconcile.js";
import { forceHttp1 } from "../http1.js";

// Before any RPC client: Node 26's fetch would otherwise use HTTP/2 (see http1.ts).
forceHttp1();

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { pack: { type: "string" } }, strict: true });
  const packId = values.pack;
  if (!packId) {
    console.error("usage: inquest-publish --pack <id>");
    return 2;
  }
  try {
    const report = await fetchReport(packId, {
      baseUrl: requireEnv("EVIDENCE_API_URL"),
      apiKey: requireEnv("API_KEY"),
    });
    const publisher = await loadKeypairFromEnv("PUBLISHER_KEYPAIR");
    const chain = createRpcChainClient({
      rpcUrl: requireEnv("RPC_URL"),
      wsUrl: process.env.RPC_WS_URL || undefined,
      payer: publisher,
    });
    const gate = process.env.GATE_PROGRAM_ID?.trim();
    const res = await reconcile(
      report,
      {
        credential: address(requireEnv("SAS_CREDENTIAL")),
        schema: address(requireEnv("SAS_SCHEMA")),
        publisher: publisher.address,
        ...(gate ? { gate: address(gate) } : {}),
      },
      chain,
    );
    console.log(JSON.stringify({ pack_id: packId, ...res }));
    return 0;
  } catch (e) {
    console.log(JSON.stringify({ pack_id: packId, action: "error", signatures: [], error: (e as Error).message }));
    return 1;
  }
}

process.exitCode = await main();
