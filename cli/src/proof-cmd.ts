// inquest-cli proof --pack <pack_id> --record <record_id> [--root <hex> | --asset <asset_id> [--rpc <url>]]
// Fetches GET {EVIDENCE_API_URL}/packs/{id}/proof/{record_id} (x-api-key: $API_KEY), verifies it
// with the independent verifier, and compares with --root or the evidence_root attested on-chain.
// Prints one JSON line. Exit 0 = match, 1 = mismatch, 2 = could not verify.
import { parseArgs } from "node:util";
import { address, createSolanaRpc, type Address } from "@solana/kit";
import {
  GATE_PROGRAM_ID,
  PACK_ID_RE,
  SAS_PROGRAM_ID,
  assertNotMainnet,
  decodeAttestationAccount,
  decodeAttestationData,
  deriveWith,
  isValidAssetId,
  toHex,
} from "@inquest/publisher";
import { HASH_HEX_RE, RECORD_ID_RE, verifyAgainstRoot } from "./proof.js";

export const PROOF_USAGE = `       inquest-cli proof --pack <pack_id> --record <record_id> (--root <hex> | --asset <asset_id> [--rpc <url>])
         env: EVIDENCE_API_URL, API_KEY; with --asset also SAS_CREDENTIAL, SAS_SCHEMA, RPC_URL (or --rpc), [GATE_PROGRAM_ID]`;

export const EXIT_MATCH = 0;
export const EXIT_MISMATCH = 1;
export const EXIT_UNVERIFIED = 2;

export interface RawAccount {
  owner: Address;
  data: Uint8Array;
}

export interface ProofCmdDeps {
  env: NodeJS.ProcessEnv;
  fetch: typeof globalThis.fetch;
  getAccount: (rpcUrl: string, account: Address) => Promise<RawAccount | null>;
  print: (line: string) => void;
}

/** Real RPC read: getAccountInfo, base64, confirmed. */
export async function rpcGetAccount(rpcUrl: string, account: Address): Promise<RawAccount | null> {
  assertNotMainnet(rpcUrl);
  const rpc = createSolanaRpc(rpcUrl);
  const { value } = await rpc.getAccountInfo(account, { encoding: "base64", commitment: "confirmed" }).send();
  if (!value) return null;
  return { owner: value.owner, data: new Uint8Array(Buffer.from(value.data[0], "base64")) };
}

export const defaultDeps = (): ProofCmdDeps => ({
  env: process.env,
  fetch: globalThis.fetch,
  getAccount: rpcGetAccount,
  print: (line) => console.log(line),
});

class Unverified extends Error {
  override name = "Unverified";
}

const envOf = (env: NodeJS.ProcessEnv, name: string): string => {
  const v = env[name]?.trim();
  if (!v) throw new Unverified(`missing env var ${name}`);
  return v;
};

export function proofUrl(baseUrl: string, packId: string, recordId: string): string {
  const base = new URL(baseUrl);
  if (base.protocol !== "http:" && base.protocol !== "https:") throw new Unverified(`unsupported API URL ${baseUrl}`);
  return `${base.toString().replace(/\/+$/, "")}/packs/${encodeURIComponent(packId)}/proof/${encodeURIComponent(recordId)}`;
}

async function fetchProof(deps: ProofCmdDeps, packId: string, recordId: string): Promise<unknown> {
  const url = proofUrl(envOf(deps.env, "EVIDENCE_API_URL"), packId, recordId);
  const res = await deps.fetch(url, {
    method: "GET",
    headers: { "x-api-key": envOf(deps.env, "API_KEY"), accept: "application/json" },
    redirect: "error",
  });
  if (!res.ok) throw new Unverified(`evidence API returned ${res.status}`);
  const body: unknown = await res.json();
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw new Unverified("proof response is not a JSON object");
  const b = body as Record<string, unknown>;
  if (b.pack_id !== packId) throw new Unverified(`proof pack_id ${JSON.stringify(b.pack_id)} != requested ${packId}`);
  if (b.record_id !== recordId) throw new Unverified(`proof record_id ${JSON.stringify(b.record_id)} != requested ${recordId}`);
  return body;
}

interface OnChainRoot {
  root: string;
  attestation: Address;
  expiry: string;
}

async function attestedRoot(deps: ProofCmdDeps, assetId: string, rpcUrl: string): Promise<OnChainRoot> {
  if (!isValidAssetId(assetId)) throw new Unverified(`invalid asset_id ${JSON.stringify(assetId)}`);
  assertNotMainnet(rpcUrl);
  const credential = address(envOf(deps.env, "SAS_CREDENTIAL"));
  const schema = address(envOf(deps.env, "SAS_SCHEMA"));
  const gateEnv = deps.env.GATE_PROGRAM_ID?.trim();
  const gate = gateEnv ? address(gateEnv) : GATE_PROGRAM_ID;
  const d = await deriveWith(assetId, credential, schema, gate);

  const acc = await deps.getAccount(rpcUrl, d.attestation);
  if (!acc) throw new Unverified(`attestation ${d.attestation} not found`);
  if (acc.owner !== SAS_PROGRAM_ID) throw new Unverified(`attestation owner ${acc.owner} is not SAS`);
  const att = decodeAttestationAccount(acc.data);
  if (att.credential !== credential || att.schema !== schema) throw new Unverified("attestation credential/schema mismatch");
  if (att.nonce !== d.asset_pda) throw new Unverified("attestation nonce is not the asset PDA");
  const fields = decodeAttestationData(att.data);
  if (fields.asset_id !== assetId) throw new Unverified(`attested asset_id ${fields.asset_id} != ${assetId}`);
  return { root: toHex(fields.evidence_root), attestation: d.attestation, expiry: att.expiry.toString() };
}

export async function runProofCommand(args: string[], deps: ProofCmdDeps = defaultDeps()): Promise<number> {
  let out: Record<string, unknown> = { command: "proof" };
  const emit = (code: number, extra: Record<string, unknown>): number => {
    out = { ...out, ...extra };
    deps.print(JSON.stringify(out));
    return code;
  };
  try {
    const { values } = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        pack: { type: "string" },
        record: { type: "string" },
        root: { type: "string" },
        asset: { type: "string" },
        rpc: { type: "string" },
      },
    });
    const { pack, record, asset } = values;
    if (!pack || !record) throw new Unverified("--pack and --record are required");
    if ((values.root === undefined) === (asset === undefined)) throw new Unverified("give exactly one of --root or --asset");
    if (values.rpc !== undefined && asset === undefined) throw new Unverified("--rpc only applies with --asset");
    if (!PACK_ID_RE.test(pack)) throw new Unverified(`invalid pack id ${JSON.stringify(pack)}`);
    if (!RECORD_ID_RE.test(record)) throw new Unverified(`invalid record id ${JSON.stringify(record)}`);
    out = { ...out, pack_id: pack, record_id: record };

    let expected: string;
    if (values.root !== undefined) {
      expected = values.root.toLowerCase();
      if (!HASH_HEX_RE.test(expected)) throw new Unverified("--root must be 64 hex chars");
      out.root_source = "argument";
    } else {
      // Read the chain first: the trusted root never comes from the proof server.
      const rpcUrl = values.rpc ?? envOf(deps.env, "RPC_URL");
      const onchain = await attestedRoot(deps, asset as string, rpcUrl);
      expected = onchain.root;
      out = { ...out, root_source: "attestation", asset_id: asset, attestation: onchain.attestation, attestation_expiry: onchain.expiry };
    }

    const proof = await fetchProof(deps, pack, record);
    const r = verifyAgainstRoot(proof, expected);
    return emit(r.ok ? EXIT_MATCH : EXIT_MISMATCH, {
      verified: r.ok,
      leaf_ok: r.leafOk,
      expected_root: expected,
      computed_root: r.computedRoot,
      computed_leaf: r.computedLeaf,
    });
  } catch (e) {
    return emit(EXIT_UNVERIFIED, { verified: false, error: (e as Error).message });
  }
}
