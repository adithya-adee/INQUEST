// Devnet adapter: read the attestation for an asset from Solana (plan §3.7,
// docs/contract/onchain-v1.md §3-5).
//
//   1. derive the attestation address exactly as the gate does, with the
//      publisher's derivation: asset_hash = SHA-256("inquest:asset:v1" || asset_id),
//      asset_pda = PDA(GATE, ["asset", asset_hash]) as the SAS nonce, plus the
//      configured credential + schema;
//   2. getAccountInfo over JSON-RPC (RPC_URL, falling back to RPC_URL_FALLBACK when
//      the primary fails) and check the owner is the SAS program;
//   3. parse the account and its inquest-asset v1 data with the publisher's strict
//      decoder, check credential/schema/nonce, and map it to an Attestation.
//
// Env: RPC_URL (required), RPC_URL_FALLBACK (optional), SAS_CREDENTIAL, SAS_SCHEMA
// (required; printed by `pnpm setup-sas`). Mainnet endpoints are refused.
import {
  OVERALL_FAIL,
  OVERALL_PASS,
  OVERALL_REVIEW,
  SAS_PROGRAM_ID,
  assertNotMainnet,
  decodeAttestationAccount,
  decodeAttestationData,
  deriveWith,
  toHex,
  type AttestationAccount,
  type AttestationFields,
  type Derivation,
} from "@inquest/publisher";
import { SourceError, type Attestation, type AttestationSource } from "./source.js";

type Address = Derivation["attestation"];

/** An account as returned by getAccountInfo; null when it doesn't exist (never created, or closed). */
export interface RpcAccount {
  owner: string;
  data: Uint8Array;
}

/** One getAccountInfo call. Throws on transport/RPC errors (which triggers the fallback). */
export type GetAccountInfo = (rpcUrl: string, address: string) => Promise<RpcAccount | null>;

export interface DevnetOptions {
  /** Defaults to process.env. Read on fetch, so a misconfigured source fails as "could not replay". */
  env?: NodeJS.ProcessEnv;
  /** Defaults to a plain JSON-RPC getAccountInfo (base64, confirmed). Injected in tests. */
  getAccountInfo?: GetAccountInfo;
}

const OVERALL: Record<number, Attestation["overall"]> = {
  [OVERALL_PASS]: "PASS",
  [OVERALL_FAIL]: "FAIL",
  [OVERALL_REVIEW]: "REVIEW",
};

export const jsonRpcGetAccountInfo: GetAccountInfo = async (rpcUrl, address) => {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "getAccountInfo",
      params: [address, { encoding: "base64", commitment: "confirmed" }],
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as {
    result?: { value: { owner: string; data: [string, string] } | null };
    error?: { code: number; message: string };
  };
  if (body.error) throw new Error(`RPC error ${body.error.code}: ${body.error.message}`);
  if (!body.result) throw new Error("RPC response has no result");
  const v = body.result.value;
  if (v === null) return null;
  if (v.data[1] !== "base64") throw new Error(`unexpected account encoding ${v.data[1]}`);
  return { owner: v.owner, data: new Uint8Array(Buffer.from(v.data[0], "base64")) };
};

export class DevnetSource implements AttestationSource {
  readonly description = "devnet";
  private readonly env: NodeJS.ProcessEnv;
  private readonly getAccountInfo: GetAccountInfo;

  constructor(opts: DevnetOptions = {}) {
    this.env = opts.env ?? process.env;
    this.getAccountInfo = opts.getAccountInfo ?? jsonRpcGetAccountInfo;
  }

  async fetch(assetId: string): Promise<Attestation> {
    const cfg = this.config();
    let d: Derivation;
    try {
      d = await deriveWith(assetId, cfg.credential, cfg.schema);
    } catch (e) {
      throw new SourceError(`cannot derive the attestation address for ${JSON.stringify(assetId)} ` +
        `(check --asset, SAS_CREDENTIAL, SAS_SCHEMA): ${(e as Error).message}`);
    }

    const acc = await this.read(cfg.rpcUrls, d.attestation);
    if (acc === null || acc.data.length === 0) {
      throw new SourceError(`no attestation (missing or revoked) for ${assetId} at ${d.attestation}`);
    }
    if (acc.owner !== SAS_PROGRAM_ID) {
      throw new SourceError(`account ${d.attestation} is owned by ${acc.owner}, not the SAS program ${SAS_PROGRAM_ID}`);
    }

    let parsed: AttestationAccount;
    let fields: AttestationFields;
    try {
      parsed = decodeAttestationAccount(acc.data);
      fields = decodeAttestationData(parsed.data);
    } catch (e) {
      throw new SourceError(`account ${d.attestation} is not a valid inquest-asset v1 attestation: ${(e as Error).message}`);
    }
    if (parsed.credential !== d.credential) {
      throw new SourceError(`attestation ${d.attestation} has credential ${parsed.credential}, expected SAS_CREDENTIAL ${d.credential}`);
    }
    if (parsed.schema !== d.schema) {
      throw new SourceError(`attestation ${d.attestation} has schema ${parsed.schema}, expected SAS_SCHEMA ${d.schema}`);
    }
    if (parsed.nonce !== d.asset_pda) {
      throw new SourceError(`attestation ${d.attestation} has nonce ${parsed.nonce}, expected asset PDA ${d.asset_pda}`);
    }

    // code_hash is compared with git HEAD and printed inside a suggested
    // `git checkout` command, so it must be a plain hex commit id.
    if (!/^[0-9a-f]{7,40}$/.test(fields.code_hash)) {
      throw new SourceError(`attestation ${d.attestation} has an invalid code_hash ${JSON.stringify(fields.code_hash)}`);
    }

    // asset_id is returned as found; replay compares it with --asset and the pack.
    return {
      asset_id: fields.asset_id,
      overall: OVERALL[fields.overall]!,
      tier: fields.tier,
      nav_total_minor: fields.nav_total_minor,
      inputs_hash: toHex(fields.inputs_hash),
      evidence_root: toHex(fields.evidence_root),
      code_hash: fields.code_hash,
      expires_at: parsed.expiry,
    };
  }

  private config(): { rpcUrls: string[]; credential: Address; schema: Address } {
    const missing = ["RPC_URL", "SAS_CREDENTIAL", "SAS_SCHEMA"].filter((k) => !this.env[k]);
    if (missing.length) {
      throw new SourceError(
        `the devnet source needs ${missing.join(", ")} in the environment ` +
          "(SAS_CREDENTIAL and SAS_SCHEMA are printed by pnpm setup-sas). " +
          "Or use --source local --report <report.json>.",
      );
    }
    const rpcUrls = [this.env.RPC_URL!, ...(this.env.RPC_URL_FALLBACK ? [this.env.RPC_URL_FALLBACK] : [])];
    // URLs can carry provider API keys, so errors name the variable, not the URL.
    rpcUrls.forEach((u, i) => {
      const name = i === 0 ? "RPC_URL" : "RPC_URL_FALLBACK";
      try {
        assertNotMainnet(u);
      } catch (e) {
        throw new SourceError(e instanceof TypeError ? `${name} is not a valid URL` : `refusing mainnet RPC in ${name}: INQUEST runs on localnet and devnet only`);
      }
    });
    return { rpcUrls, credential: this.env.SAS_CREDENTIAL as Address, schema: this.env.SAS_SCHEMA as Address };
  }

  /** Primary first; on a transport/RPC error try the fallback. A missing account is not an error. */
  private async read(urls: string[], address: Address): Promise<RpcAccount | null> {
    const errors: string[] = [];
    for (const [i, u] of urls.entries()) {
      try {
        return await this.getAccountInfo(u, address);
      } catch (e) {
        errors.push(`${i === 0 ? "RPC_URL" : "RPC_URL_FALLBACK"}: ${(e as Error).message}`);
      }
    }
    throw new SourceError(`cannot read the attestation over RPC (${errors.join("; ")})`);
  }
}
