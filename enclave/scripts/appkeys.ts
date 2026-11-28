// Private dstack simulator app keys (see src/appkeys.ts).
//
//   pnpm enclave:appkeys --out <path>                 generate a fresh file (0600, never overwrites)
//   tsx enclave/scripts/appkeys.ts check <path> [--upstream <public appkeys.json>] [--require-private]
//
// Never prints key bytes. It prints the path, the file's SHA-256 (an identifier,
// not a secret) and the enclave Solana pubkey the file yields.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { AppKeysError, PUBLIC_SIMULATOR_PUBKEY, checkAppKeysFile, writeNewAppKeys } from "../src/appkeys.js";

const USAGE = `usage: pnpm enclave:appkeys --out <path>
       tsx enclave/scripts/appkeys.ts check <path> [--upstream <path>] [--require-private]`;

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv.filter((a) => a !== "--"),
    allowPositionals: true,
    strict: true,
    options: {
      out: { type: "string" },
      upstream: { type: "string" },
      "require-private": { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const [cmd = "generate", file] = positionals;
  if (cmd === "generate") {
    if (!values.out) {
      console.error(`enclave:appkeys: --out <path> is required\n${USAGE}`);
      return 2;
    }
    const out = resolve(values.out);
    const { pubkey } = writeNewAppKeys(out);
    console.log(`wrote ${out} (mode 0600)`);
    console.log(`  enclave signer pubkey: ${pubkey}`);
    console.log("  back this file up now: losing it means a new enclave key (re-run pnpm devnet:setup --enclave-url ... --rotate).");
    console.log(`  start the simulator with it: ENCLAVE_APPKEYS=${out} enclave/scripts/simulator.sh start --devnet`);
    return 0;
  }
  if (cmd === "check") {
    if (!file) {
      console.error(`enclave:appkeys check: missing <path>\n${USAGE}`);
      return 2;
    }
    const c = checkAppKeysFile(resolve(file), values.upstream ? resolve(values.upstream) : undefined);
    console.log(`appkeys ${resolve(file)}: sha256 ${c.fingerprint}, enclave signer ${c.pubkey}${c.public ? " (PUBLIC upstream simulator keys)" : ""}`);
    if (c.looseMode) console.error("  warning: the file is readable by group/others; chmod 600 it");
    if (values["require-private"] && c.public) {
      console.error(
        `refusing: these are the PUBLIC upstream dstack simulator app keys (signer ${PUBLIC_SIMULATOR_PUBKEY}); anyone can derive the ` +
          "enclave's signing and storage keys from them. Generate private ones: pnpm enclave:appkeys --out <path outside the repo>",
      );
      return 3;
    }
    return 0;
  }
  console.error(`enclave:appkeys: unknown command ${cmd}\n${USAGE}`);
  return 2;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`enclave:appkeys: ${e instanceof AppKeysError ? e.message : (e as Error).message}`);
  process.exitCode = 1;
}
