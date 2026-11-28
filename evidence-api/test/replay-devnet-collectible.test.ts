// Collectible attestations through the devnet source, with an injected RPC. No network.
// Pins fixtures/vectors/attestation_collectible.json (the publisher encoder's bytes for
// report_collectible_pass.json) to what replay reads back from chain.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { concatBytes, deriveWith, fromHex, i64, u8, vec, type Derivation } from "@inquest/publisher";
import { DevnetSource, type GetAccountInfo, type RpcAccount } from "../src/replay/devnet.js";
import { replay } from "../src/replay/replay.js";
import type { GitProbe } from "../src/config.js";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const read = (p: string) => JSON.parse(readFileSync(`${REPO}fixtures/${p}`, "utf8"));
const base = read("vectors/attestation.json");
const vector = read("vectors/attestation_collectible.json");
const report = read(vector.report);
const SAS = base.programs.sas as string;
const ASSET = vector.expected.asset_id as string; // INQ-CL-2026-0001
const ENV = { RPC_URL: "http://127.0.0.1:8899", SAS_CREDENTIAL: base.derivation.credential, SAS_SCHEMA: base.derivation.schema };

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** base58 -> 32 bytes (Solana addresses). */
function addrBytes(a: string): Uint8Array {
  let n = 0n;
  for (const ch of a) n = n * 58n + BigInt(B58.indexOf(ch));
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--, n >>= 8n) out[i] = Number(n & 0xffn);
  return out;
}

/** A SAS Attestation account for this asset carrying `data` (contract §5 layout). */
function account(d: Derivation, data: Uint8Array, expiry: bigint): Uint8Array {
  const tail = fromHex(base.account_hex).slice(-72); // signer(32) expiry(8) token_account(32)
  return concatBytes([
    u8(2), addrBytes(d.asset_pda), addrBytes(d.credential), addrBytes(d.schema), vec(data),
    tail.slice(0, 32), i64(expiry), tail.slice(40),
  ]);
}

async function setup() {
  const d = await deriveWith(ASSET, ENV.SAS_CREDENTIAL, ENV.SAS_SCHEMA);
  const acc: RpcAccount = { owner: SAS, data: account(d, fromHex(vector.data_hex), BigInt(vector.expiry)) };
  const getAccountInfo: GetAccountInfo = async (_url, address) => (address === d.attestation ? acc : null);
  return new DevnetSource({ env: ENV, getAccountInfo });
}

describe("devnet source: collectible attestation vector", () => {
  it("decodes the vector to the fields of report_collectible_pass.json", async () => {
    const att = await (await setup()).fetch(ASSET);
    expect(att).toMatchObject({
      asset_id: ASSET,
      overall: vector.expected.overall,
      tier: vector.expected.tier,
      nav_total_minor: BigInt(vector.expected.nav_total_minor),
      inputs_hash: vector.expected.inputs_hash,
      evidence_root: vector.expected.evidence_root,
      code_hash: vector.expected.code_hash,
    });
    expect(vector.expected).toMatchObject({ inputs_hash: report.inputs_hash, evidence_root: report.evidence_root, code_hash: report.code_hash });
  });

  it("the clean cindermaw pack replays against it with every field matching", async () => {
    const git: GitProbe = { head: () => report.code_hash, dirty: () => [] };
    const r = await replay({
      packDir: `${REPO}fixtures/collectibles/cindermaw/clean`,
      secret: Buffer.alloc(32, 7),
      assetId: ASSET,
      source: await setup(),
      git,
    });
    expect(r.fields.filter((f) => !f.match)).toEqual([]);
  });

  it("the forged-slab pack does not match it", async () => {
    const git: GitProbe = { head: () => report.code_hash, dirty: () => [] };
    const r = await replay({
      packDir: `${REPO}fixtures/collectibles/cindermaw/forged_slab`,
      secret: Buffer.alloc(32, 7),
      assetId: ASSET,
      source: await setup(),
      git,
    });
    expect(r.fields.filter((f) => !f.match).map((f) => f.field)).toContain("overall");
  });
});
