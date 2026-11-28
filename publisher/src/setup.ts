// SAS setup: credential "inquest" (signers = [publisher]) and schema
// "inquest-asset" v1. Dry-run by default; sending needs --send AND --rpc.
// Used by scripts/setup-sas.ts.
import { parseArgs } from "node:util";
import { address, type Address, type Instruction } from "@solana/kit";
import { createRpcChainClient } from "./chain.js";
import { CREDENTIAL_NAME, SCHEMA_NAME, SCHEMA_VERSION } from "./constants.js";
import { credentialAddress, schemaAddress } from "./derive.js";
import { loadKeypairFromEnv } from "./keys.js";
import { createCredentialIx, createSchemaIx } from "./sas.js";

export interface SetupPlan {
  admin: Address;
  publisher: Address;
  credential: Address;
  schema: Address;
  credentialIx: Instruction;
  schemaIx: Instruction;
}

export async function planSetup(admin: Address, publisher: Address): Promise<SetupPlan> {
  if (admin === publisher) throw new Error("admin and publisher must be different keys");
  const credential = await credentialAddress(admin);
  const schema = await schemaAddress(credential);
  return {
    admin,
    publisher,
    credential,
    schema,
    credentialIx: createCredentialIx({ payer: admin, authority: admin, credential, signers: [publisher] }),
    schemaIx: createSchemaIx({ payer: admin, authority: admin, credential, schema }),
  };
}

export interface SetupArgs {
  send: boolean;
  rpc?: string;
  admin?: string;
  publisher?: string;
}

export const SETUP_USAGE = `usage: setup-sas [--dry-run] [--admin <pubkey>] [--publisher <pubkey>]
       setup-sas --send --rpc <url>        (signs with ADMIN_KEYPAIR)
  Pubkeys default to the keypairs at ADMIN_KEYPAIR / PUBLISHER_KEYPAIR.`;

export function parseSetupArgs(argv: string[]): SetupArgs {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      "dry-run": { type: "boolean" },
      send: { type: "boolean" },
      rpc: { type: "string" },
      admin: { type: "string" },
      publisher: { type: "string" },
    },
  });
  if (values.send && values["dry-run"]) throw new Error("--send and --dry-run are mutually exclusive");
  if (values.send && !values.rpc) throw new Error("--send requires --rpc <url>");
  return {
    send: values.send === true,
    ...(values.rpc ? { rpc: values.rpc } : {}),
    ...(values.admin ? { admin: values.admin } : {}),
    ...(values.publisher ? { publisher: values.publisher } : {}),
  };
}

export async function runSetup(
  argv: string[],
  out: (line: string) => void = (l) => process.stdout.write(l + "\n"),
  log: (line: string) => void = (l) => process.stderr.write(l + "\n"),
): Promise<void> {
  const args = parseSetupArgs(argv);
  const adminSigner = args.send || !args.admin ? await loadKeypairFromEnv("ADMIN_KEYPAIR") : undefined;
  const admin = args.admin ? address(args.admin) : adminSigner!.address;
  if (adminSigner && adminSigner.address !== admin) throw new Error("--admin does not match ADMIN_KEYPAIR");
  const publisher = args.publisher ? address(args.publisher) : (await loadKeypairFromEnv("PUBLISHER_KEYPAIR")).address;

  const p = await planSetup(admin, publisher);
  log(`# credential "${CREDENTIAL_NAME}" authority=${p.admin} signers=[${p.publisher}]`);
  log(`# schema "${SCHEMA_NAME}" v${SCHEMA_VERSION}`);

  if (args.send) {
    const chain = createRpcChainClient({ rpcUrl: args.rpc!, payer: adminSigner! });
    for (const [label, addr, ix] of [
      ["credential", p.credential, p.credentialIx],
      ["schema", p.schema, p.schemaIx],
    ] as const) {
      if (await chain.getAccount(addr)) {
        log(`# ${label} ${addr} already exists; skipping`);
        continue;
      }
      log(`# ${label} created: ${await chain.send([ix])}`);
    }
  } else {
    log("# dry run: nothing sent (use --send --rpc <url> to create)");
  }
  out(`SAS_CREDENTIAL=${p.credential}`);
  out(`SAS_SCHEMA=${p.schema}`);
}
