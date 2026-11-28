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
/**
 * Upper bound on how long a timed-out send keeps its asset locked while the
 * raw send is still pending. A transaction cannot land after its blockhash
 * expires (150 slots, about 60-90 s), so after this the lock is safe to drop
 * even if the RPC client never settles.
 */
export const DEFAULT_LOCK_HOLD_MAX_MS = 180_000;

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
  /** Max time a pending raw send keeps the asset locked after a timeout (default 180 s). */
  lockHoldMaxMs?: number;
}

export function makePublisher(d: PublisherDeps): PublishFn {
  const chainMs = d.chainTimeoutMs ?? DEFAULT_CHAIN_TIMEOUT_MS;
  const holdMax = d.lockHoldMaxMs ?? DEFAULT_LOCK_HOLD_MAX_MS;
  // Serialize per asset: two publishes for the same asset would race on the
  // same attestation PDA; different assets proceed independently.
  //
  // The caller gets a timeout error as soon as a call exceeds chainTimeoutMs,
  // but the asset stays locked until every RAW send of that attempt has
  // settled (or holdMax passed): a timed-out transaction may still land, and
  // the next reconcile must see its effect rather than race it.
  const tails = new Map<string, Promise<void>>();
  const locked = <T>(key: string, fn: (chain: ChainClient) => Promise<T>): Promise<T> => {
    const prev = tails.get(key) ?? Promise.resolve();
    const rawSends: Promise<unknown>[] = [];
    const attemptChain: ChainClient = {
      getAccount: (a) => withTimeout(d.chain.getAccount(a), chainMs, "RPC getAccount"),
      send: (ixs) => {
        const raw = d.chain.send(ixs);
        rawSends.push(raw);
        return withTimeout(raw, chainMs, "RPC send/confirm");
      },
    };
    const result = prev.then(() => fn(attemptChain));
    const release: Promise<void> = result
      .then(
        () => undefined,
        () => undefined,
      )
      .then(async () => {
        if (rawSends.length === 0) return;
        let timer: NodeJS.Timeout | undefined;
        const cap = new Promise<void>((r) => (timer = setTimeout(r, holdMax)));
        await Promise.race([Promise.allSettled(rawSends).then(() => undefined), cap]);
        clearTimeout(timer);
      });
    tails.set(key, release);
    void release.then(() => {
      if (tails.get(key) === release) tails.delete(key);
    });
    return result;
  };

  return async (packId) => {
    try {
      const report = await withTimeout(d.fetchReport(packId), d.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS, "evidence API fetch");
      const res = await locked(report.asset_id, (chain) =>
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
