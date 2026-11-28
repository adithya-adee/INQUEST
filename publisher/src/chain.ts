// Real ChainClient over JSON-RPC. Used only by the bins at runtime;
// tests inject fakes or LiteSVM instead.
import {
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  fetchEncodedAccount,
  getSignatureFromTransaction,
  sendAndConfirmTransactionFactory,
  assertIsTransactionWithBlockhashLifetime,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import type { ChainAccount, ChainClient } from "./reconcile.js";
import { buildSignedTransaction } from "./tx.js";

export function wsUrlFor(rpcUrl: string): string {
  const u = new URL(rpcUrl);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  if (u.port === "8899") u.port = "8900"; // solana-test-validator convention
  return u.toString();
}

/** Refuse mainnet: INQUEST runs on localnet and devnet only. */
export function assertNotMainnet(rpcUrl: string): void {
  if (/mainnet/i.test(new URL(rpcUrl).hostname)) throw new Error(`refusing mainnet RPC ${rpcUrl}`);
}

export function createRpcChainClient(opts: {
  rpcUrl: string;
  wsUrl?: string | undefined;
  payer: TransactionSigner;
  signers?: readonly TransactionSigner[];
}): ChainClient {
  assertNotMainnet(opts.rpcUrl);
  const rpc = createSolanaRpc(opts.rpcUrl);
  const rpcSubscriptions = createSolanaRpcSubscriptions(opts.wsUrl ?? wsUrlFor(opts.rpcUrl));
  const sendAndConfirm = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions });
  const signers = [opts.payer, ...(opts.signers ?? [])];

  return {
    async getAccount(address: Address): Promise<ChainAccount | null> {
      const acc = await fetchEncodedAccount(rpc, address, { commitment: "confirmed" });
      return acc.exists ? { owner: acc.programAddress, data: acc.data } : null;
    },
    async send(instructions: readonly Instruction[]): Promise<string> {
      const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      const tx = await buildSignedTransaction(instructions, opts.payer, signers, lifetime);
      assertIsTransactionWithBlockhashLifetime(tx);
      await sendAndConfirm(tx, { commitment: "confirmed" });
      return getSignatureFromTransaction(tx);
    },
  };
}
