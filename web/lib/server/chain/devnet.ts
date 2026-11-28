// Devnet (real) chain adapter, wrapping Engineer B's exports:
//   publish        = fetchReport + reconcile, sent as one transaction signed by the publisher
//   getAttestation = deriveWith + account read + decodeAttestationAccount/Data
//   checkGate      = requireVerifiedIx + configPda, signed by the caller with
//                    buildSignedTransaction and sent with skipPreflight, so a refused purchase
//                    lands as a failed transaction with a signature; the failure is mapped with
//                    extractCustomErrorCode + gateErrorName.
import "server-only";
import {
  address,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  type Address,
  type Instruction,
  type Signature,
  type TransactionSigner,
} from "@solana/kit";
import {
  GATE_PROGRAM_ID,
  SAS_PROGRAM_ID,
  buildSignedTransaction,
  configPda,
  deriveWith,
  isValidAssetId,
  reconcile,
  type ChainClient,
} from "@inquest/publisher";
import { extractCustomErrorCode, gateErrorName, requireVerifiedIx } from "@inquest/cli";
import type { AttestationView, GateView, PublishView } from "@/lib/shared/chain-types";
import type { DevnetSettings, WebConfig } from "../config";
import type { ChainAdapter } from "./adapter";
import type { DevnetRpc, SignatureStatus } from "./rpc";
import { pullReport } from "./report";
import { attestationView } from "./view";

export interface DevnetDeps {
  rpc: DevnetRpc;
  /** Loaded lazily so the server starts without keypairs; only publish/buy need them. */
  publisher: () => Promise<TransactionSigner>;
  caller: () => Promise<TransactionSigner>;
  fetch?: typeof fetch;
  /** Confirmation polling; tests shorten these. */
  pollMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** RPC errors can carry bigints. */
const show = (v: unknown) => JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x));

export class ConfirmTimeout extends Error {}

export class DevnetAdapter implements ChainAdapter {
  readonly mode = "devnet" as const;
  private readonly credential: Address;
  private readonly schema: Address;
  private readonly gate: Address;

  constructor(
    private readonly cfg: WebConfig,
    settings: DevnetSettings,
    private readonly deps: DevnetDeps,
  ) {
    this.credential = address(settings.credential);
    this.schema = address(settings.schema);
    this.gate = settings.gate ? address(settings.gate) : GATE_PROGRAM_ID;
  }

  /** Build, sign, send and wait for one transaction. Resolves with its final status. */
  private async submit(
    instructions: readonly Instruction[],
    payer: TransactionSigner,
    skipPreflight: boolean,
  ): Promise<{ signature: Signature; err: unknown }> {
    const lifetime = await this.deps.rpc.latestBlockhash();
    const tx = await buildSignedTransaction(instructions, payer, [], lifetime);
    const signature = getSignatureFromTransaction(tx);
    await this.deps.rpc.send(getBase64EncodedWireTransaction(tx), { skipPreflight });
    const st = await this.confirm(signature);
    return { signature, err: st.err };
  }

  private async confirm(signature: Signature): Promise<SignatureStatus> {
    const poll = this.deps.pollMs ?? 500;
    const deadline = this.deps.timeoutMs ?? 45_000;
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    for (let waited = 0; waited <= deadline; waited += poll) {
      const st = await this.deps.rpc.status(signature);
      if (st && (st.err || st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return st;
      await sleep(poll);
    }
    throw new ConfirmTimeout(`transaction ${signature} was not confirmed within ${Math.round(deadline / 1000)} s`);
  }

  async publish(packId: string): Promise<PublishView> {
    const report = await pullReport(this.cfg, packId, this.deps.fetch);
    const publisher = await this.deps.publisher();
    const client: ChainClient = {
      getAccount: (a) => this.deps.rpc.getAccount(a),
      send: async (ixs) => {
        const { signature, err } = await this.submit(ixs, publisher, false);
        if (err) throw new Error(`publish transaction ${signature} failed: ${show(err)}`);
        return signature;
      },
    };
    const r = await reconcile(
      report,
      { credential: this.credential, schema: this.schema, publisher: publisher.address, gate: this.gate },
      client,
    );
    return { mode: this.mode, assetId: r.asset_id, action: r.action, attestation: r.attestation, signatures: r.signatures };
  }

  async getAttestation(assetId: string): Promise<AttestationView | null> {
    const d = await deriveWith(assetId, this.credential, this.schema, this.gate);
    const acc = await this.deps.rpc.getAccount(d.attestation);
    if (!acc || acc.owner !== SAS_PROGRAM_ID) return null;
    return attestationView(this.mode, d.attestation, acc);
  }

  async checkGate(assetId: string): Promise<GateView> {
    const base = { mode: this.mode, assetId, program: this.gate as string };
    if (!isValidAssetId(assetId)) return { ...base, ok: false, code: 6009, error: "InvalidAssetId", signature: null };
    const d = await deriveWith(assetId, this.credential, this.schema, this.gate);
    const ix = requireVerifiedIx({ assetId, config: await configPda(this.gate), attestation: d.attestation, gate: this.gate });
    // skipPreflight: a refusal must land on chain as a failed transaction, with a signature.
    const { signature, err } = await this.submit([ix], await this.deps.caller(), true);
    if (!err) return { ...base, ok: true, signature };
    const code = extractCustomErrorCode(err);
    if (code === undefined) {
      throw new Error(`purchase transaction ${signature} failed without a gate error: ${show(err)}`);
    }
    return { ...base, ok: false, code, error: gateErrorName(code) ?? `Custom error ${code}`, signature };
  }

  async reset(): Promise<void> {
    // Nothing to clear on a real chain. Reset demo republishes the clean packs instead.
  }
}
