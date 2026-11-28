// "How it's verified": what the enclave says about itself (GET {ENCLAVE_URL}/attestation, public) and
// whether the gate has its EnclaveRecord on chain. Display only: the web server verifies nothing
// cryptographic here. The gate enforces the registered measurement on every require_verified, and
// `pnpm --filter @inquest/enclave verify` checks the quote against a configured trust root.
import "server-only";
import { address, type Address } from "@solana/kit";
import type { Cluster, EnclaveSettings } from "../config";
import type { ChainRpc } from "./rpc";

export interface TeeView {
  /** The key that signs attestations inside the TEE (base58). */
  pubkey: string;
  codeHash: string;
  /** 5 = Intel TDX, as the enclave reports it. */
  platform: number;
  /** RTMR3, the app measurement the gate's enclave policy pins. */
  measurementHex: string;
  /** SHA-256 of the quote. */
  docHashHex: string;
  /** sha256:<hex> of the root certificate in the quote's chain, as the enclave claims it. */
  trustRootFingerprint: string | null;
  /** The signer's EnclaveRecord on the gate (ENCLAVE_RECORD), and whether the account exists there. */
  record: { address: string; onChain: boolean } | null;
  /** The enclave's key is the one local:up registered (ENCLAVE_PUBKEY), when that is known. */
  pubkeyMatchesStack: boolean | null;
  cluster: Cluster;
  /** One honest sentence about what this proves on this cluster. */
  trustNote: string;
}

interface EnclaveAttestation {
  pubkey: string;
  code_hash: string;
  platform: number;
  measurement_hex: string;
  doc_hash_hex: string;
  trust_root_fingerprint: string | null;
}

export class TeeUnavailable extends Error {}

export const TRUST_NOTE: Record<Cluster, string> = {
  localnet:
    "Local TEE: the dstack simulator, with quotes signed by the INQUEST local dev root on this machine. It shows the flow, not hardware protection. On Phala Cloud the same quote chains to Intel's root.",
  devnet: "The quote's chain names the root above. Check it yourself with `pnpm --filter @inquest/enclave verify` before trusting it.",
};

export async function teeView(
  settings: EnclaveSettings,
  opts: { cluster: Cluster; gate: Address; rpc: Pick<ChainRpc, "getAccount">; record?: string; expectedPubkey?: string; fetch?: typeof fetch },
): Promise<TeeView> {
  const f = opts.fetch ?? fetch;
  let body: Partial<EnclaveAttestation>;
  try {
    const res = await f(`${settings.url}/attestation`, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = (await res.json()) as Partial<EnclaveAttestation>;
  } catch (e) {
    throw new TeeUnavailable(`The enclave at ${settings.url} didn't return its attestation (${(e as Error).message}). Is it running?`);
  }
  if (typeof body.pubkey !== "string" || typeof body.measurement_hex !== "string" || typeof body.code_hash !== "string") {
    throw new TeeUnavailable("The enclave's /attestation reply is missing pubkey, code_hash or measurement_hex.");
  }
  let record: TeeView["record"] = null;
  if (opts.record) {
    const acc = await opts.rpc.getAccount(address(opts.record));
    record = { address: opts.record, onChain: Boolean(acc && acc.owner === opts.gate) };
  }
  return {
    pubkey: body.pubkey,
    codeHash: body.code_hash,
    platform: typeof body.platform === "number" ? body.platform : 0,
    measurementHex: body.measurement_hex,
    docHashHex: typeof body.doc_hash_hex === "string" ? body.doc_hash_hex : "",
    trustRootFingerprint: typeof body.trust_root_fingerprint === "string" ? body.trust_root_fingerprint : null,
    record,
    pubkeyMatchesStack: opts.expectedPubkey ? opts.expectedPubkey === body.pubkey : null,
    cluster: opts.cluster,
    trustNote: TRUST_NOTE[opts.cluster],
  };
}
