import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createKeyPairSignerFromPrivateKeyBytes,
  decompileTransactionMessage,
  getBase58Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type Address,
  type Base64EncodedWireTransaction,
  type Blockhash,
  type Instruction,
  type KeyPairSigner,
  type Signature,
} from "@solana/kit";
import { GATE_PROGRAM_ID, SAS_PROGRAM_ID, credentialAddress, schemaAddress } from "@inquest/publisher";
import { REQUIRE_VERIFIED_DISCRIMINATOR } from "@inquest/cli";
import { ConfirmTimeout, DevnetAdapter } from "@/lib/server/chain/devnet";
import { RpcError, kitRpc, type DevnetRpc, type SignatureStatus } from "@/lib/server/chain/rpc";
import { GateFailure, simulateRequireVerified } from "@/lib/server/chain/simulated";
import { SimulatedSas } from "@/lib/server/chain/sim-sas";
import { explorerQuery, webConfig, type WebConfig } from "@/lib/server/config";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));
const REPORTS: Record<string, unknown> = {
  pass: fixture("report_collectible_pass.json"),
  fail: fixture("report_collectible_fail_c03.json"),
};
const ASSET = "INQ-CL-2026-0001";
const NOW = 1795824000 + 3600;
const cfg: WebConfig = { evidenceApiUrl: "http://api.test", apiKey: "k", chain: "devnet", repoRoot: "." };

const apiFetch = (async (url: string | URL) => {
  const id = /\/packs\/([^/]+)\/report$/.exec(String(url))?.[1] ?? "";
  // A real API returns the report of the pack asked for; the publisher refuses any other pack_id.
  return REPORTS[id] ? Response.json({ ...(REPORTS[id] as object), pack_id: id }) : new Response("{}", { status: 404 });
}) as typeof fetch;

interface Sent {
  skipPreflight: boolean;
  feePayer: Address;
  instructions: readonly Instruction[];
  signature: Signature;
}

/**
 * A fake cluster behind the DevnetRpc seam. Sent transactions are decoded from their wire
 * bytes; SAS instructions run on an in-memory SAS, gate instructions run require_verified's
 * checks. `override` forces the status of the next transaction.
 */
class FakeCluster implements DevnetRpc {
  readonly sas = new SimulatedSas();
  readonly sent: Sent[] = [];
  private readonly statuses = new Map<string, SignatureStatus>();
  override: SignatureStatus | "never" | null = null;

  constructor(private readonly gateCtx: { publisher: Address; credential: Address; schema: Address; gate: Address }) {}

  getAccount(a: Address) {
    return this.sas.getAccount(a);
  }

  async latestBlockhash() {
    return { blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 100n };
  }

  async send(wire: Base64EncodedWireTransaction, { skipPreflight }: { skipPreflight: boolean }): Promise<Signature> {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
    const msg = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(tx.messageBytes));
    const feePayer = msg.feePayer.address;
    const sigBytes = tx.signatures[feePayer];
    if (!sigBytes) throw new Error("fee payer did not sign");
    const signature = getBase58Decoder().decode(sigBytes) as Signature;
    this.sent.push({ skipPreflight, feePayer, instructions: msg.instructions, signature });

    if (this.override === "never") return signature;
    if (this.override) {
      this.statuses.set(signature, this.override);
      return signature;
    }
    let err: unknown = null;
    try {
      for (const ix of msg.instructions) {
        if (ix.programAddress === SAS_PROGRAM_ID) await this.sas.send([ix]);
        else if (ix.programAddress === this.gateCtx.gate) {
          const data = ix.data ?? new Uint8Array();
          const len = new DataView(data.buffer, data.byteOffset + 8, 4).getUint32(0, true);
          const assetId = new TextDecoder().decode(data.subarray(12, 12 + len));
          await simulateRequireVerified(this.sas, this.gateCtx, assetId, NOW);
        }
      }
    } catch (e) {
      if (!(e instanceof GateFailure)) throw e;
      err = { InstructionError: [0, { Custom: e.code }] };
    }
    this.statuses.set(signature, { err, confirmationStatus: "confirmed" });
    return signature;
  }

  async status(sig: Signature) {
    return this.statuses.get(sig) ?? null;
  }
}

let keys: Promise<{ publisher: KeyPairSigner; caller: KeyPairSigner; credential: Address; schema: Address }> | undefined;
const getKeys = () =>
  (keys ??= (async () => {
    const publisher = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(3));
    const caller = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(4));
    const admin = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(5));
    const credential = await credentialAddress(admin.address);
    return { publisher, caller, credential, schema: await schemaAddress(credential) };
  })());

async function setup() {
  const k = await getKeys();
  const cluster = new FakeCluster({ publisher: k.publisher.address, credential: k.credential, schema: k.schema, gate: GATE_PROGRAM_ID });
  const adapter = new DevnetAdapter(
    cfg,
    { rpcUrl: "http://localhost:8899", credential: k.credential, schema: k.schema, gate: undefined },
    {
      rpc: cluster,
      publisher: async () => k.publisher,
      caller: async () => k.caller,
      fetch: apiFetch,
      pollMs: 1,
      timeoutMs: 20,
      sleep: async () => {},
    },
  );
  return { adapter, cluster, k };
}

describe("devnet adapter: publish (fetchReport + reconcile over RPC)", () => {
  it("creates the attestation in one transaction signed by the publisher, with preflight", async () => {
    const { adapter, cluster, k } = await setup();
    const r = await adapter.publish("pass");
    expect(r).toMatchObject({ mode: "devnet", action: "create", assetId: ASSET });
    expect(r.signatures).toHaveLength(1);
    const [tx] = cluster.sent;
    expect(tx).toMatchObject({ skipPreflight: false, feePayer: k.publisher.address, signature: r.signatures[0] });
    expect(tx?.instructions.map((i) => [i.programAddress, i.data?.[0]])).toEqual([[SAS_PROGRAM_ID, 6]]);
    expect(await adapter.getAttestation(ASSET)).toMatchObject({ mode: "devnet", overall: "PASS", tier: 3, address: r.attestation });
  });

  it("sends nothing when the attestation is already current", async () => {
    const { adapter, cluster } = await setup();
    await adapter.publish("pass");
    expect((await adapter.publish("pass")).action).toBe("unchanged");
    expect(cluster.sent).toHaveLength(1);
  });

  it("revokes on a FAIL report, then no-ops", async () => {
    const { adapter, cluster } = await setup();
    await adapter.publish("pass");
    const r = await adapter.publish("fail");
    expect(r.action).toBe("revoke");
    expect(cluster.sent[1]?.instructions.map((i) => i.data?.[0])).toEqual([7]);
    expect(await adapter.getAttestation(ASSET)).toBeNull();
    expect((await adapter.publish("fail")).action).toBe("noop");
  });

  it("fails loudly when the publish transaction fails on chain", async () => {
    const { adapter, cluster } = await setup();
    cluster.override = { err: { InstructionError: [0, { Custom: 1n }] }, confirmationStatus: "confirmed" };
    await expect(adapter.publish("pass")).rejects.toThrow(/publish transaction .* failed: .*"Custom":"1"/);
  });
});

describe("devnet adapter: checkGate (require_verified, skipPreflight)", () => {
  it("allows a published PASS and returns the signature", async () => {
    const { adapter, cluster, k } = await setup();
    await adapter.publish("pass");
    const r = await adapter.checkGate(ASSET);
    expect(r).toMatchObject({ mode: "devnet", ok: true, program: GATE_PROGRAM_ID });
    const tx = cluster.sent.at(-1);
    expect(tx).toMatchObject({ skipPreflight: true, feePayer: k.caller.address, signature: r.signature });
    expect(tx?.instructions[0]?.programAddress).toBe(GATE_PROGRAM_ID);
    expect(Array.from(tx?.instructions[0]?.data?.subarray(0, 8) ?? [])).toEqual(Array.from(REQUIRE_VERIFIED_DISCRIMINATOR));
  });

  it("lands a refused purchase as a failed transaction: AttestationMissing with a signature", async () => {
    const { adapter, cluster } = await setup();
    await adapter.publish("pass");
    await adapter.publish("fail");
    const r = await adapter.checkGate(ASSET);
    expect(r).toMatchObject({ ok: false, error: "AttestationMissing", code: 6000 });
    expect(r.signature).toBe(cluster.sent.at(-1)?.signature);
    expect(cluster.sent.at(-1)?.skipPreflight).toBe(true);
  });

  it.each([
    [6003, "Expired"],
    [6006, "ChecksNotPassed"],
    [6099, "Custom error 6099"],
  ])("maps custom error %i to %s", async (code, name) => {
    const { adapter, cluster } = await setup();
    cluster.override = { err: { InstructionError: [0, { Custom: code }] }, confirmationStatus: "confirmed" };
    expect(await adapter.checkGate(ASSET)).toMatchObject({ ok: false, code, error: name });
  });

  it("throws on a failure that isn't a gate error", async () => {
    const { adapter, cluster } = await setup();
    cluster.override = { err: "InsufficientFundsForFee", confirmationStatus: null };
    await expect(adapter.checkGate(ASSET)).rejects.toThrow(/without a gate error/);
  });

  it("times out when the transaction never confirms", async () => {
    const { adapter, cluster } = await setup();
    cluster.override = "never";
    await expect(adapter.checkGate(ASSET)).rejects.toBeInstanceOf(ConfirmTimeout);
  });

  it("refuses an invalid asset id without sending", async () => {
    const { adapter, cluster } = await setup();
    expect(await adapter.checkGate("bad id")).toMatchObject({ ok: false, error: "InvalidAssetId", code: 6009, signature: null });
    expect(cluster.sent).toHaveLength(0);
  });
});

describe("chain configuration", () => {
  it("CHAIN_MODE selects the adapter mode, defaulting to simulated", () => {
    expect(webConfig({}).chain).toBe("simulated");
    expect(webConfig({ CHAIN_MODE: "devnet" }).chain).toBe("devnet");
    expect(() => webConfig({ CHAIN_MODE: "mainnet" })).toThrow(/CHAIN_MODE/);
  });

  it("kitRpc refuses mainnet", () => {
    expect(() => kitRpc("https://api.mainnet-beta.solana.com")).toThrow(/mainnet/);
    expect(() => kitRpc("https://api.devnet.solana.com")).not.toThrow();
  });

  it("names the RPC when it is unreachable", async () => {
    const rpc = kitRpc("http://127.0.0.1:1");
    const err = await rpc.latestBlockhash().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect((err as Error).message).toContain("The Solana RPC at http://127.0.0.1:1 didn't answer");
  });

  it("explorer links use devnet, or a custom cluster for a local validator", () => {
    expect(explorerQuery({ RPC_URL: "https://api.devnet.solana.com" })).toBe("cluster=devnet");
    expect(explorerQuery({ RPC_URL: "http://127.0.0.1:8899" })).toBe("cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A8899");
    expect(explorerQuery({})).toBe("cluster=devnet");
  });
});
