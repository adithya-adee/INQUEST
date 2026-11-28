import { describe, expect, it, vi } from "vitest";
import { address, type Instruction } from "@solana/kit";
import { parseReport, type ChainClient, type PublisherReport } from "@inquest/publisher";
import { createIdentity, makePublisher, timeoutFetch, withTimeout, TimeoutError } from "../src/index.js";
import { CODE_HASH, memoryQe, mockDstack, repoJson } from "./helpers.js";

const PASS = parseReport(repoJson("fixtures/report_pass.json"));
const OTHER: PublisherReport = { ...PASS, asset_id: "INQ-OTHER-0002" };
const CREDENTIAL = address("6kpNtAqjtZCsUR9Y9CfEpbmrVc2zJfvWuBQkjoyRrA5z");
const SCHEMA = address("BnFhqY6ouGTRQx7fqBXd7pRPqPWwhUAzBJxZXZuTB5Ca");
const signer = (await createIdentity(mockDstack().client, CODE_HASH, { qe: memoryQe })).signer;

/** Chain whose first send blocks until released; later sends resolve at once. */
function gatedChain() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const sent: Instruction[][] = [];
  const chain: ChainClient = {
    getAccount: async () => null,
    send: async (ixs) => {
      sent.push([...ixs]);
      const n = sent.length;
      if (n === 1) await gate;
      return `sig${n}`;
    },
  };
  return { chain, sent, release };
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
/** Wait for a condition instead of a fixed delay (signing is async; CI runners vary in speed). */
const until = (cond: () => void) => vi.waitFor(cond, { timeout: 5_000, interval: 5 });
const reports: Record<string, PublisherReport> = { a1: PASS, a2: PASS, b: OTHER };
const fetchReport = async (id: string) => reports[id]!;

describe("publisher concurrency", () => {
  it("a stuck publish for one asset does not block another asset", async () => {
    const g = gatedChain();
    const publish = makePublisher({ signer, credential: CREDENTIAL, schema: SCHEMA, fetchReport, chain: g.chain });
    const a = publish("a1");
    await until(() => expect(g.sent).toHaveLength(1)); // a1 is stuck in send
    const b = await publish("b");
    expect(b).toMatchObject({ asset_id: "INQ-OTHER-0002", action: "create", signatures: ["sig2"] });
    g.release();
    expect(await a).toMatchObject({ asset_id: PASS.asset_id, action: "create", signatures: ["sig1"] });
  });

  it("publishes for the same asset run one after the other", async () => {
    const g = gatedChain();
    const publish = makePublisher({ signer, credential: CREDENTIAL, schema: SCHEMA, fetchReport, chain: g.chain });
    const first = publish("a1");
    const second = publish("a2");
    await until(() => expect(g.sent).toHaveLength(1)); // first is stuck in send
    await tick(50);
    expect(g.sent).toHaveLength(1); // second still waits for the first's lock
    g.release();
    expect((await first).signatures).toEqual(["sig1"]);
    expect((await second).signatures).toEqual(["sig2"]);
  });
});

describe("publisher timeouts", () => {
  it("bounds the RPC send and frees the asset lock", async () => {
    let calls = 0;
    const chain: ChainClient = {
      getAccount: async () => null,
      send: () => (++calls === 1 ? new Promise<string>(() => {}) : Promise.resolve("sig-ok")),
    };
    const publish = makePublisher({ signer, credential: CREDENTIAL, schema: SCHEMA, fetchReport, chain, chainTimeoutMs: 30 });
    const line = await publish("a1");
    expect(line).toMatchObject({ action: "error", signatures: [] });
    expect(line.error).toMatch(/RPC send\/confirm timed out after 30 ms/);
    expect(await publish("a2")).toMatchObject({ action: "create", signatures: ["sig-ok"] });
  });

  it("bounds getAccount", async () => {
    const chain: ChainClient = { getAccount: () => new Promise(() => {}), send: async () => "x" };
    const line = await makePublisher({ signer, credential: CREDENTIAL, schema: SCHEMA, fetchReport, chain, chainTimeoutMs: 30 })("a1");
    expect(line.error).toMatch(/RPC getAccount timed out/);
  });

  it("bounds the evidence API fetch", async () => {
    const chain: ChainClient = { getAccount: async () => null, send: async () => "x" };
    const line = await makePublisher({
      signer,
      credential: CREDENTIAL,
      schema: SCHEMA,
      fetchReport: () => new Promise(() => {}),
      chain,
      fetchTimeoutMs: 30,
    })("a1");
    expect(line.error).toMatch(/evidence API fetch timed out after 30 ms/);
  });

  it("timeoutFetch passes an AbortSignal that fires", async () => {
    const hanging = ((_u: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
    await expect(timeoutFetch(30, hanging)("http://127.0.0.1:1/x")).rejects.toThrow(/timeout|aborted/i);
  });

  it("withTimeout resolves fast promises and rejects slow ones", async () => {
    expect(await withTimeout(Promise.resolve(7), 50, "x")).toBe(7);
    await expect(withTimeout(new Promise(() => {}), 10, "slow op")).rejects.toThrow(TimeoutError);
  });
});
