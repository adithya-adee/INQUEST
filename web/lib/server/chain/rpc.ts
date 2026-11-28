// The only RPC surface the real chain adapter uses. Small on purpose, so tests can fake it.
// The real implementation is @solana/kit over HTTP JSON-RPC (no websockets: confirmation
// is polled, which also works for transactions sent with skipPreflight).
import "server-only";
import {
  createSolanaRpc,
  fetchEncodedAccount,
  type Address,
  type Base64EncodedWireTransaction,
  type Signature,
} from "@solana/kit";
import { assertNotMainnet, type ChainAccount, type Lifetime } from "@inquest/publisher";

export interface SignatureStatus {
  /** Raw TransactionError, e.g. { InstructionError: [0, { Custom: 6000 }] }; null on success. */
  err: unknown;
  confirmationStatus: "processed" | "confirmed" | "finalized" | null;
}

export interface ChainRpc {
  getAccount(address: Address): Promise<ChainAccount | null>;
  latestBlockhash(): Promise<Lifetime>;
  send(wire: Base64EncodedWireTransaction, opts: { skipPreflight: boolean }): Promise<Signature>;
  /** null while the cluster hasn't seen the signature yet. */
  status(signature: Signature): Promise<SignatureStatus | null>;
}

/** The RPC itself failed (unreachable, rate-limited, rejected the request). */
export class RpcError extends Error {}

/** The RPC's host only: provider URLs carry API keys in the path or query, and errors reach the browser. */
export function rpcHost(rpcUrl: string): string {
  try {
    return new URL(rpcUrl).host;
  } catch {
    return "the configured RPC";
  }
}

/** Drop query strings and userinfo from any URL inside an error message. */
export function scrubUrls(text: string): string {
  return text.replace(/\b(https?|wss?):\/\/[^\s"'<>)]+/g, (u) => {
    try {
      const p = new URL(u);
      return `${p.protocol}//${p.host}${p.pathname === "/" ? "" : "/…"}`;
    } catch {
      return "<url>";
    }
  });
}

export function kitRpc(rpcUrl: string): ChainRpc {
  assertNotMainnet(rpcUrl);
  const rpc = createSolanaRpc(rpcUrl);
  const host = rpcHost(rpcUrl);

  const named =
    <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
    async (...a: A): Promise<R> => {
      try {
        return await fn(...a);
      } catch (e) {
        const why = scrubUrls(e instanceof Error ? e.message : String(e));
        throw new RpcError(`The Solana RPC at ${host} didn't answer (${why}). Check RPC_URL, then try again.`);
      }
    };

  return {
    getAccount: named(async (address: Address) => {
      const acc = await fetchEncodedAccount(rpc, address, { commitment: "confirmed" });
      return acc.exists ? { owner: acc.programAddress, data: acc.data } : null;
    }),
    latestBlockhash: named(async () => (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value),
    send: named(async (wire: Base64EncodedWireTransaction, { skipPreflight }: { skipPreflight: boolean }) =>
      rpc.sendTransaction(wire, { encoding: "base64", skipPreflight, preflightCommitment: "confirmed" }).send(),
    ),
    status: named(async (signature: Signature) => {
      const s = (await rpc.getSignatureStatuses([signature]).send()).value[0];
      return s ? { err: s.err, confirmationStatus: s.confirmationStatus } : null;
    }),
  };
}
