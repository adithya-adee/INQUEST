// In-memory ChainClient that applies SAS Create/Close attestation semantics
// by decoding the instruction bytes, so reconcile tests exercise real ixs.
import { getAddressEncoder, type Address, type Instruction } from "@solana/kit";
import { Reader, SAS_PROGRAM_ID, concatBytes, i64, vec, type ChainAccount, type ChainClient } from "../src/index.js";

export class FakeChain implements ChainClient {
  readonly accounts = new Map<Address, ChainAccount>();
  readonly sent: Instruction[][] = [];

  async getAccount(address: Address): Promise<ChainAccount | null> {
    return this.accounts.get(address) ?? null;
  }

  async send(instructions: readonly Instruction[]): Promise<string> {
    this.sent.push([...instructions]);
    // Atomic: apply to a copy, commit only if every ix succeeds.
    const next = new Map(this.accounts);
    for (const ix of instructions) {
      if (ix.programAddress !== SAS_PROGRAM_ID) throw new Error("unexpected program");
      const accs = ix.accounts ?? [];
      const data = ix.data ?? new Uint8Array();
      const at = (i: number): Address => {
        const a = accs[i];
        if (!a) throw new Error(`missing account ${i}`);
        return a.address;
      };
      if (data[0] === 6) {
        const target = at(4);
        if (next.has(target)) throw new Error("account already in use");
        const r = new Reader(data.slice(1));
        const nonce = r.bytes(32);
        const body = r.vec();
        const expiry = r.i64();
        r.end();
        const enc = getAddressEncoder();
        const bytes = concatBytes([
          Uint8Array.of(2),
          nonce,
          new Uint8Array(enc.encode(at(2))),
          new Uint8Array(enc.encode(at(3))),
          vec(body),
          new Uint8Array(enc.encode(at(1))),
          i64(expiry),
          new Uint8Array(32),
        ]);
        next.set(target, { owner: SAS_PROGRAM_ID, data: bytes });
      } else if (data[0] === 7) {
        const target = at(3);
        if (!next.delete(target)) throw new Error("close: account missing");
      } else {
        throw new Error(`unexpected SAS tag ${data[0]}`);
      }
    }
    for (const k of [...this.accounts.keys()]) this.accounts.delete(k);
    for (const [k, v] of next) this.accounts.set(k, v);
    return `sig${this.sent.length}`;
  }

  tags(): number[][] {
    return this.sent.map((tx) => tx.map((ix) => ix.data?.[0] ?? -1));
  }
}
