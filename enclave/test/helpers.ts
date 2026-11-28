import { readFileSync } from "node:fs";
import type { Instruction } from "@solana/kit";
import { fromHex, type ChainClient } from "@inquest/publisher";
import {
  OFFSETS,
  generateDevPki,
  loadTrustRoots,
  signQuote,
  toPem,
  type Attestation,
  type DstackLike,
  type QuoteSigner,
} from "../src/index.js";

/** Raw dstack simulator response, as the enclave sees it before the Quoting Service signs it. */
export type SimFixture = Omit<Attestation, "trust_root_fingerprint"> & { source: string };

export const SIM: SimFixture = JSON.parse(
  readFileSync(new URL("./fixtures/sim-quote.json", import.meta.url), "utf8"),
) as SimFixture;

export const SIM_QUOTE: Uint8Array = fromHex(SIM.quote_hex);

export const CODE_HASH = "bd8e8f51fe1ec51689120973243395cb18ca53bf";

export function repoJson(rel: string): unknown {
  return JSON.parse(readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8"));
}

/** Deterministic in-memory test seed; never written anywhere. */
export function testSeed(fill = 7): Uint8Array {
  return Uint8Array.from({ length: 32 }, (_, i) => (i * 31 + fill) & 0xff);
}

/** Mock dstack: fixed key, and the simulator fixture quote with report_data patched in (as the simulator does). */
export function mockDstack(seed: Uint8Array = testSeed(), opts: { corrupt?: boolean } = {}) {
  const calls: { getKey: unknown[][]; getQuote: Uint8Array[] } = { getKey: [], getQuote: [] };
  const client: DstackLike = {
    async getKey(...args) {
      calls.getKey.push(args);
      return { key: seed };
    },
    async getQuote(reportData) {
      calls.getQuote.push(reportData);
      const q = SIM_QUOTE.slice();
      q.set(opts.corrupt ? new Uint8Array(64) : reportData, OFFSETS.reportData);
      return { quote: Buffer.from(q).toString("hex"), event_log: SIM.event_log };
    },
  };
  return { client, calls };
}

export class RecordingChain implements ChainClient {
  readonly sent: Instruction[][] = [];
  async getAccount(): Promise<null> {
    return null;
  }
  async send(instructions: readonly Instruction[]) {
    this.sent.push([...instructions]);
    return `sig${this.sent.length}`;
  }
}

/** In-memory dev PKI + Quoting Service for tests (keys never leave memory). */
export const PKI = generateDevPki();
export const DEV_ROOTS = loadTrustRoots(toPem(PKI.root.cert.raw));
export const memoryQe: QuoteSigner = { sign: async (q) => signQuote(PKI, q) };
