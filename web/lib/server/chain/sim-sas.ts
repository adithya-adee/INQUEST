// An in-memory stand-in for the SAS program, used by simulated mode. It executes the
// instructions Adii's publisher builds (createAttestationIx / closeAttestationIx), and
// stores accounts in the exact byte layout decodeAttestationAccount parses. Only the
// chain is simulated; the reconcile logic and encoding are the real publisher code.
import "server-only";
import { getAddressDecoder, getAddressEncoder, type Address, type Instruction } from "@solana/kit";
import {
  IX_CLOSE_ATTESTATION,
  IX_CREATE_ATTESTATION,
  Reader,
  SAS_ATTESTATION_DISCRIMINATOR,
  SAS_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  concatBytes,
  i64,
  u8,
  vec,
  type ChainAccount,
  type ChainClient,
} from "@inquest/publisher";

export class SimulatedSas implements ChainClient {
  private readonly accounts = new Map<string, ChainAccount>();
  private sent = 0;

  async getAccount(addr: Address): Promise<ChainAccount | null> {
    return this.accounts.get(addr) ?? null;
  }

  async send(instructions: readonly Instruction[]): Promise<string> {
    // All-or-nothing, like one transaction.
    const next = new Map(this.accounts);
    for (const ix of instructions) apply(next, ix);
    this.accounts.clear();
    for (const [k, v] of next) this.accounts.set(k, v);
    this.sent += 1;
    return `simulated-${this.sent}`;
  }

  clear(): void {
    this.accounts.clear();
  }
}

function apply(accounts: Map<string, ChainAccount>, ix: Instruction): void {
  if (ix.programAddress !== SAS_PROGRAM_ID) throw new Error(`simulated chain only runs SAS, got ${ix.programAddress}`);
  const data = ix.data;
  const accs = ix.accounts ?? [];
  if (!data || data.length === 0) throw new Error("empty instruction data");
  const at = (i: number): Address => {
    const a = accs[i];
    if (!a) throw new Error(`missing account ${i}`);
    return a.address;
  };
  if (data[0] === IX_CREATE_ATTESTATION) {
    // accounts: payer, signer, credential, schema, attestation, system
    const r = new Reader(data.subarray(1));
    const nonce = getAddressDecoder().decode(r.bytes(32));
    const body = r.vec();
    const expiry = r.i64();
    r.end();
    const attestation = at(4);
    if (accounts.has(attestation)) throw new Error(`attestation ${attestation} already exists`);
    const enc = getAddressEncoder();
    const bytes = concatBytes([
      u8(SAS_ATTESTATION_DISCRIMINATOR),
      new Uint8Array(enc.encode(nonce)),
      new Uint8Array(enc.encode(at(2))),
      new Uint8Array(enc.encode(at(3))),
      vec(body),
      new Uint8Array(enc.encode(at(1))),
      i64(expiry),
      new Uint8Array(enc.encode(SYSTEM_PROGRAM_ID)),
    ]);
    accounts.set(attestation, { owner: SAS_PROGRAM_ID, data: bytes });
    return;
  }
  if (data[0] === IX_CLOSE_ATTESTATION) {
    // accounts: payer, signer, credential, attestation, ...
    const attestation = at(3);
    if (!accounts.delete(attestation)) throw new Error(`attestation ${attestation} does not exist`);
    return;
  }
  throw new Error(`simulated SAS does not support instruction ${data[0]}`);
}
