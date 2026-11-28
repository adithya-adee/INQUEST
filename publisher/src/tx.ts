// Transaction assembly shared by the RPC client and LiteSVM tests.
import {
  addSignersToTransactionMessage,
  appendTransactionMessageInstructions,
  createTransactionMessage,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Blockhash,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";

export interface Lifetime {
  blockhash: Blockhash;
  lastValidBlockHeight: bigint;
}

/** One v0 transaction with all instructions, signed by every signer that appears in them. */
export async function buildSignedTransaction(
  instructions: readonly Instruction[],
  feePayer: TransactionSigner,
  signers: readonly TransactionSigner[],
  lifetime: Lifetime,
) {
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
    (m) => addSignersToTransactionMessage([...signers], m),
  );
  return signTransactionMessageWithSigners(msg);
}
