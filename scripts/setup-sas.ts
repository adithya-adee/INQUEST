// Create the INQUEST SAS credential + schema. Dry-run unless --send --rpc.
//   pnpm setup-sas -- --admin <pubkey> --publisher <pubkey>   (dry run)
//   pnpm setup-sas -- --send --rpc <url>                      (real; devnet/localnet only)
// Prints SAS_CREDENTIAL= / SAS_SCHEMA= lines on stdout for .env.
import { SETUP_USAGE, runSetup } from "../publisher/src/setup.js";
import { forceHttp1 } from "../publisher/src/http1.js";

// Before any RPC client: Node 26's fetch would otherwise use HTTP/2 (see http1.ts).
forceHttp1();

try {
  await runSetup(process.argv.slice(2).filter((a) => a !== "--"));
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n${SETUP_USAGE}\n`);
  process.exitCode = 1;
}
