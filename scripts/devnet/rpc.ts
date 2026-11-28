// JSON-RPC over plain fetch for public clusters: retry with backoff on 429/5xx
// and network errors, rotate to RPC_URL_FALLBACK, and confirm transactions by
// polling getSignatureStatuses (no websockets). Tests inject `fetch` and `sleep`.
import {
  address,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { buildSignedTransaction, type ChainAccount, type ChainClient } from "@inquest/publisher";
import { checkGenesis, type Cluster } from "./cluster.js";

/** JSON-RPC error codes that mean "this node, right now": retry elsewhere/later. */
const TRANSIENT_RPC_CODES = new Set([-32005, -32014, -32016]);

export class RpcHttpError extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(`RPC ${url} returned HTTP ${status}`);
  }
}

/** A JSON-RPC error object. For a failed preflight, `cause` is the tx error and `context.logs` the logs. */
export class RpcError extends Error {
  readonly context: { logs?: string[] };
  constructor(
    readonly code: number,
    message: string,
    readonly data?: { err?: unknown; logs?: string[] } | undefined,
  ) {
    super(`RPC error ${code}: ${message}${data?.logs?.length ? `\n${data.logs.join("\n")}` : ""}`, { cause: data?.err });
    this.context = data?.logs ? { logs: data.logs } : {};
  }
}

export class TxExpiredError extends Error {}

/** The transaction landed but failed. `cause` is the on-chain error ({ InstructionError: ... }). */
export class TxFailedError extends Error {
  constructor(
    readonly signature: string,
    readonly err: unknown,
  ) {
    super(`transaction ${signature} failed: ${JSON.stringify(err)}`, { cause: err });
  }
}

export function isTransient(e: unknown): boolean {
  if (e instanceof RpcHttpError) return e.status === 429 || e.status >= 500;
  if (e instanceof RpcError) return TRANSIENT_RPC_CODES.has(e.code);
  if (e instanceof TxExpiredError) return true;
  if (e instanceof Error) {
    if (e.name === "AbortError" || e.name === "TimeoutError") return true;
    if (e instanceof TypeError && /fetch failed/i.test(e.message)) return true;
    if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(e.message)) return true;
  }
  return false;
}

/** Exponential backoff with a cap; Retry-After wins when the server sends one. */
export function backoffMs(attempt: number, baseMs: number, maxMs: number, retryAfterMs?: number): number {
  if (retryAfterMs !== undefined && retryAfterMs >= 0) return Math.min(retryAfterMs, maxMs * 4);
  return Math.min(maxMs, baseMs * 2 ** attempt);
}

function parseRetryAfter(v: string | null): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n * 1000 : undefined;
}

export interface PoolOptions {
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  log?: (line: string) => void;
}

export class RpcPool {
  private urls: string[];
  private current = 0;
  private id = 0;
  private readonly doFetch: typeof globalThis.fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly retries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly timeoutMs: number;
  private readonly log: (line: string) => void;

  constructor(urls: readonly string[], opts: PoolOptions = {}) {
    if (urls.length === 0) throw new Error("RpcPool needs at least one URL");
    this.urls = [...urls];
    this.doFetch = opts.fetch ?? globalThis.fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.retries = opts.retries ?? 6;
    this.baseDelayMs = opts.baseDelayMs ?? 500;
    this.maxDelayMs = opts.maxDelayMs ?? 8_000;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.log = opts.log ?? (() => {});
  }

  get endpoints(): readonly string[] {
    return this.urls;
  }
  get primary(): string {
    return this.urls[0] as string;
  }

  /** One request to one URL, no retry. */
  async callOn<T>(url: string, method: string, params: unknown[] = []): Promise<T> {
    const res = await this.doFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new RpcHttpError(url, res.status, parseRetryAfter(res.headers.get("retry-after")));
    const body = (await res.json()) as { result?: T; error?: { code: number; message: string; data?: { err?: unknown; logs?: string[] } } };
    if (body.error) throw new RpcError(body.error.code, body.error.message, body.error.data);
    return body.result as T;
  }

  /** Retry transient failures with backoff, moving to the next endpoint each time. */
  async call<T>(method: string, params: unknown[] = []): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const url = this.urls[this.current] as string;
      try {
        return await this.callOn<T>(url, method, params);
      } catch (e) {
        if (!isTransient(e) || attempt >= this.retries) throw e;
        const wait = backoffMs(attempt, this.baseDelayMs, this.maxDelayMs, e instanceof RpcHttpError ? e.retryAfterMs : undefined);
        if (this.urls.length > 1) this.current = (this.current + 1) % this.urls.length;
        this.log(`    (rpc ${method}: ${(e as Error).message}; retry ${attempt + 1}/${this.retries} in ${wait} ms via ${this.urls[this.current]})`);
        await this.sleep(wait);
      }
    }
  }

  /**
   * Cluster guard: every endpoint must be on an allowed cluster. An unreachable
   * fallback is dropped (with a warning); an unreachable primary is an error.
   * Endpoints on different clusters are refused.
   */
  async verifyCluster(allowCluster?: string): Promise<Cluster> {
    let cluster: Cluster | undefined;
    const keep: string[] = [];
    for (const [i, url] of this.urls.entries()) {
      let genesis: string;
      try {
        genesis = await withRetry(() => this.callOn<string>(url, "getGenesisHash"), this.sleep, 3);
      } catch (e) {
        if (i === 0) throw new Error(`cannot reach ${url} (getGenesisHash): ${(e as Error).message}`, { cause: e });
        this.log(`    warning: fallback RPC ${url} unreachable (${(e as Error).message}); not using it`);
        continue;
      }
      const c = checkGenesis(genesis, allowCluster);
      if (cluster && cluster.genesis !== c.genesis) throw new Error(`RPC endpoints disagree: ${url} is on genesis ${c.genesis}, ${this.urls[0]} on ${cluster.genesis}`);
      cluster = c;
      keep.push(url);
    }
    this.urls = keep;
    this.current = 0;
    return cluster as Cluster;
  }

  // --- typed helpers ---------------------------------------------------------

  async getAccount(addr: Address | string): Promise<(ChainAccount & { executable: boolean; lamports: bigint }) | null> {
    const r = await this.call<{ value: { owner: string; data: [string, string]; executable: boolean; lamports: number } | null }>("getAccountInfo", [
      addr,
      { encoding: "base64", commitment: "confirmed" },
    ]);
    if (!r.value) return null;
    return {
      owner: address(r.value.owner),
      data: new Uint8Array(Buffer.from(r.value.data[0], "base64")),
      executable: r.value.executable,
      lamports: BigInt(r.value.lamports),
    };
  }

  async getBalance(addr: Address): Promise<bigint> {
    const r = await this.call<{ value: number }>("getBalance", [addr, { commitment: "confirmed" }]);
    return BigInt(r.value);
  }

  /** Logs of a confirmed transaction; public RPCs can lag behind the status, so poll a little. */
  async transactionLogs(sig: string, timeoutMs = 30_000): Promise<string[]> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const tx = await this.call<{ meta?: { logMessages?: string[] } } | null>("getTransaction", [
        sig,
        { commitment: "confirmed", maxSupportedTransactionVersion: 0, encoding: "json" },
      ]);
      if (tx) return [...(tx.meta?.logMessages ?? [])];
      if (Date.now() > until) throw new Error(`getTransaction(${sig}) still empty after ${timeoutMs / 1000}s`);
      await this.sleep(1_000);
    }
  }
}

async function withRetry<T>(f: () => Promise<T>, sleep: (ms: number) => Promise<void>, tries: number): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (!isTransient(e) || i + 1 >= tries) throw e;
      await sleep(backoffMs(i, 500, 4_000));
    }
  }
}

export interface SendResult {
  signature: string;
  /** null = success; otherwise the on-chain error (only with skipPreflight). */
  err: unknown;
}

export interface SendOptions {
  signers?: readonly TransactionSigner[];
  skipPreflight?: boolean;
  timeoutMs?: number;
  pollMs?: number;
  rebroadcastMs?: number;
}

/**
 * Sign, send and confirm by polling. With preflight (default) a simulation
 * failure throws RpcError (code -32002, `cause` = tx error, logs attached).
 * With skipPreflight the tx lands even if it fails; the error is returned.
 */
export async function sendAndPoll(pool: RpcPool, instructions: readonly Instruction[], payer: TransactionSigner, opts: SendOptions = {}): Promise<SendResult> {
  const bh = await pool.call<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const lifetime = { blockhash: bh.value.blockhash as never, lastValidBlockHeight: BigInt(bh.value.lastValidBlockHeight) };
  const tx = await buildSignedTransaction(instructions, payer, [payer, ...(opts.signers ?? [])], lifetime);
  const signature = getSignatureFromTransaction(tx);
  const wire = getBase64EncodedWireTransaction(tx);
  const sendParams = [wire, { encoding: "base64", skipPreflight: opts.skipPreflight === true, preflightCommitment: "confirmed" }];
  await pool.call<string>("sendTransaction", sendParams);

  const pollMs = opts.pollMs ?? 1_000;
  const rebroadcastMs = opts.rebroadcastMs ?? 4_000;
  const until = Date.now() + (opts.timeoutMs ?? 90_000);
  let lastSend = Date.now();
  for (;;) {
    const st = await pool.call<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>("getSignatureStatuses", [[signature]]);
    const s = st.value[0];
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return { signature, err: s.err ?? null };
    if (s?.err) return { signature, err: s.err };
    const height = await pool.call<number>("getBlockHeight", [{ commitment: "confirmed" }]);
    if (BigInt(height) > lifetime.lastValidBlockHeight) throw new TxExpiredError(`transaction ${signature} expired before it was confirmed (blockhash too old)`);
    if (Date.now() > until) throw new TxExpiredError(`transaction ${signature} not confirmed after ${(opts.timeoutMs ?? 90_000) / 1000}s`);
    if (Date.now() - lastSend >= rebroadcastMs) {
      // Same signed bytes, same signature: rebroadcasting is idempotent.
      await pool.call<string>("sendTransaction", [wire, { encoding: "base64", skipPreflight: true }]).catch(() => undefined);
      lastSend = Date.now();
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** Like sendAndPoll but throws TxFailedError if the transaction failed on-chain. */
export async function sendOk(pool: RpcPool, instructions: readonly Instruction[], payer: TransactionSigner, opts: SendOptions = {}): Promise<string> {
  const r = await sendAndPoll(pool, instructions, payer, opts);
  if (r.err) throw new TxFailedError(r.signature, r.err);
  return r.signature;
}

/** The publisher's ChainClient over the pool: same reconcile code, polling confirmation. */
export function poolChainClient(pool: RpcPool, payer: TransactionSigner, onSent?: (sig: string) => void): ChainClient {
  return {
    async getAccount(addr) {
      const a = await pool.getAccount(addr);
      return a ? { owner: a.owner, data: a.data } : null;
    },
    async send(instructions) {
      const sig = await sendOk(pool, instructions, payer);
      onSent?.(sig);
      return sig;
    },
  };
}
