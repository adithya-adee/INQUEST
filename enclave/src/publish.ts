// /publish: pull the report by pack_id from the evidence API and run the
// publisher's reconcile with the ENCLAVE key as publisher. Same log line as
// `inquest-publish`.
import { address, type Address, type KeyPairSigner } from "@solana/kit";
import {
  createRpcChainClient,
  fetchReport,
  reconcile,
  requireEnv,
  type ApiConfig,
  type ChainClient,
  type PublisherReport,
} from "@inquest/publisher";

export interface PublishLine {
  pack_id: string;
  action: string;
  signatures: string[];
  asset_id?: string;
  attestation?: string;
  error?: string;
}

export type PublishFn = (packId: string) => Promise<PublishLine>;

export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
export const DEFAULT_CHAIN_TIMEOUT_MS = 60_000;

export class TimeoutError extends Error {
  override name = "TimeoutError";
}

/** Reject after `ms`. The underlying operation is not cancelled, but the caller (and its lock) is freed. */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`${what} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

/** ChainClient whose every call is bounded by `ms`. */
export function timeoutChain(chain: ChainClient, ms: number): ChainClient {
  return {
    getAccount: (a) => withTimeout(chain.getAccount(a), ms, "RPC getAccount"),
    send: (ixs) => withTimeout(chain.send(ixs), ms, "RPC send/confirm"),
  };
}

/** fetch with an AbortSignal timeout on every request. */
export function timeoutFetch(ms: number, base: typeof fetch = fetch): typeof fetch {
  return (input, init) => base(input, { ...init, signal: AbortSignal.timeout(ms) });
}

export interface PublisherDeps {
  signer: KeyPairSigner;
  credential: Address;
  schema: Address;
  gate?: Address | undefined;
  fetchReport: (packId: string) => Promise<PublisherReport>;
  chain: ChainClient;
  /** Bound on fetchReport (default 15 s); the real fetch also carries an AbortSignal. */
  fetchTimeoutMs?: number;
  /** Bound on each RPC call (default 60 s). */
  chainTimeoutMs?: number;
}

export function makePublisher(d: PublisherDeps): PublishFn {
  const chain = timeoutChain(d.chain, d.chainTimeoutMs ?? DEFAULT_CHAIN_TIMEOUT_MS);
  // Serialize per asset: two publishes for the same asset would race on the
  // same attestation PDA; different assets proceed independently.
  const tails = new Map<string, Promise<unknown>>();
  const locked = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const prev = tails.get(key) ?? Promise.resolve();
    const p = prev.then(fn, fn);
    tails.set(key, p);
    void p.finally(() => {
      if (tails.get(key) === p) tails.delete(key);
    }).catch(() => {});
    return p;
  };

  return async (packId) => {
    try {
      const report = await withTimeout(d.fetchReport(packId), d.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS, "evidence API fetch");
      const res = await locked(report.asset_id, () =>
        reconcile(
          report,
          {
            credential: d.credential,
            schema: d.schema,
            publisher: d.signer.address,
            ...(d.gate ? { gate: d.gate } : {}),
          },
          chain,
        ),
      );
      return { pack_id: packId, ...res };
    } catch (e) {
      return { pack_id: packId, action: "error", signatures: [], error: (e as Error).message };
    }
  };
}

/** Env: EVIDENCE_API_URL, API_KEY, RPC_URL, [RPC_WS_URL], SAS_CREDENTIAL, SAS_SCHEMA, [GATE_PROGRAM_ID]. */
export function publisherFromEnv(signer: KeyPairSigner, env: NodeJS.ProcessEnv = process.env): PublishFn {
  const api: ApiConfig = {
    baseUrl: requireEnv("EVIDENCE_API_URL", env),
    apiKey: requireEnv("API_KEY", env),
    fetch: timeoutFetch(DEFAULT_FETCH_TIMEOUT_MS),
  };
  const gate = env.GATE_PROGRAM_ID?.trim();
  return makePublisher({
    signer,
    credential: address(requireEnv("SAS_CREDENTIAL", env)),
    schema: address(requireEnv("SAS_SCHEMA", env)),
    gate: gate ? address(gate) : undefined,
    fetchReport: (id) => fetchReport(id, api),
    chain: createRpcChainClient({
      rpcUrl: requireEnv("RPC_URL", env),
      wsUrl: env.RPC_WS_URL?.trim() || undefined,
      payer: signer,
    }),
  });
}
