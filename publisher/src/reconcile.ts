// Publisher reconcile (contract §10).
//
//   report PASS   + no attestation -> CreateAttestation
//   report PASS   + attestation    -> CloseAttestation + CreateAttestation in ONE tx
//   FAIL / REVIEW + attestation    -> CloseAttestation (revoke)
//   FAIL / REVIEW + none           -> no-op
//
// `plan` is the pure table. `reconcile` executes it against an injected
// ChainClient and adds one idempotency rule: PASS + an attestation whose
// data, expiry and signer already equal what would be written -> unchanged.
import type { Address, Instruction } from "@solana/kit";
import { SAS_PROGRAM_ID } from "./constants.js";
import { deriveWith } from "./derive.js";
import { decodeAttestationAccount, encodeAttestationData } from "./encoder.js";
import { reportToFields, type PublisherReport } from "./report.js";
import { closeAttestationIx, createAttestationIx } from "./sas.js";
import { toHex } from "./bytes.js";

export type Verdict = "PASS" | "FAIL" | "REVIEW";
export type Step = "close" | "create";
export type Action = "create" | "refresh" | "revoke" | "noop" | "unchanged";

export interface Plan {
  action: Action;
  /** Steps to run, in order, all in a single transaction. Empty = send nothing. */
  steps: readonly Step[];
}

export function plan(verdict: Verdict, exists: boolean): Plan {
  if (verdict === "PASS") {
    return exists ? { action: "refresh", steps: ["close", "create"] } : { action: "create", steps: ["create"] };
  }
  return exists ? { action: "revoke", steps: ["close"] } : { action: "noop", steps: [] };
}

export interface ChainAccount {
  owner: Address;
  data: Uint8Array;
}

/** The only chain surface the publisher needs; inject a fake in tests. */
export interface ChainClient {
  /** null when the account does not exist (never created or closed). */
  getAccount(address: Address): Promise<ChainAccount | null>;
  /** Send all instructions in ONE transaction signed by the publisher; returns the signature. */
  send(instructions: readonly Instruction[]): Promise<string>;
}

export interface PublisherContext {
  credential: Address;
  schema: Address;
  /** Publisher key: payer and the credential's authorized signer. */
  publisher: Address;
  gate?: Address;
}

export interface ReconcileResult {
  asset_id: string;
  attestation: Address;
  action: Action;
  signatures: string[];
}

export async function reconcile(
  report: PublisherReport,
  ctx: PublisherContext,
  chain: ChainClient,
): Promise<ReconcileResult> {
  const d = await deriveWith(report.asset_id, ctx.credential, ctx.schema, ctx.gate);
  const existing = await chain.getAccount(d.attestation);
  if (existing && existing.owner !== SAS_PROGRAM_ID) {
    throw new Error(`account at ${d.attestation} is owned by ${existing.owner}, not SAS`);
  }

  let p = plan(report.overall, existing !== null);
  let create: Instruction | undefined;

  if (report.overall === "PASS") {
    const { fields, expiry } = reportToFields(report);
    const data = encodeAttestationData(fields);
    if (existing) {
      const cur = decodeAttestationAccount(existing.data);
      if (
        toHex(cur.data) === toHex(data) &&
        cur.expiry === expiry &&
        cur.signer === ctx.publisher &&
        cur.nonce === d.asset_pda
      ) {
        p = { action: "unchanged", steps: [] };
      }
    }
    create = createAttestationIx({
      payer: ctx.publisher,
      signer: ctx.publisher,
      credential: ctx.credential,
      schema: ctx.schema,
      attestation: d.attestation,
      nonce: d.asset_pda,
      data,
      expiry,
    });
  }

  const ixs: Instruction[] = p.steps.map((s) => {
    if (s === "close") {
      return closeAttestationIx({
        payer: ctx.publisher,
        signer: ctx.publisher,
        credential: ctx.credential,
        attestation: d.attestation,
      });
    }
    if (!create) throw new Error("create step without a PASS report");
    return create;
  });

  const signatures = ixs.length > 0 ? [await chain.send(ixs)] : [];
  return { asset_id: report.asset_id, attestation: d.attestation, action: p.action, signatures };
}
