// Collectible packs (fixtures/collectibles/) run through the enclave unchanged: the enclave reuses
// evidence-api's pipeline in-process, so the collectible checks and NAV arrive with no enclave code.
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Manifest, Report } from "@inquest/core";
import { loadPackDir, runPipeline, runStoredPack } from "@inquest/evidence-api";
import { SealedPackStore, createEnclaveService, createIdentity, type EnclaveService } from "../src/index.js";
import { memoryQe, mockDstack } from "./helpers.js";

const FIX = new URL("../../fixtures/", import.meta.url);
const KEY = "test-api-key";
/** pack_id and pack_secret every committed report fixture uses (evidence-api scripts/report-fixtures.ts). */
const FIXTURE_ID = "pk_fixture";
const FIXTURE_SECRET = Buffer.alloc(32, 7);

const CASES = [
  ["cindermaw/clean", "report_collectible_pass.json", "PASS"],
  ["cindermaw/forged_slab", "report_collectible_fail_c03.json", "FAIL"],
] as const;

const fixtureText = (file: string) => readFileSync(new URL(file, FIX), "utf8");
/** The collectible fixtures were all made at one commit; the enclave runs with that code_hash. */
const CODE_HASH = (JSON.parse(fixtureText(CASES[0][1])) as Report).code_hash;

function loadPack(variant: string): { dir: URL; manifest: Manifest; files: Map<string, Uint8Array> } {
  const dir = new URL(`collectibles/${variant}/`, FIX);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as Manifest;
  const files = new Map(manifest.files.map((f) => [f.name, new Uint8Array(readFileSync(new URL(f.name, dir)))] as const));
  return { dir, manifest, files };
}

let app: EnclaveService;
let base: string;
let dataDir: string;
let store: SealedPackStore;

beforeAll(async () => {
  for (const [, file] of CASES) expect((JSON.parse(fixtureText(file)) as Report).code_hash).toBe(CODE_HASH);
  const id = await createIdentity(mockDstack().client, CODE_HASH, { qe: memoryQe });
  dataDir = mkdtempSync(join(tmpdir(), "inquest-collectible-"));
  store = new SealedPackStore(dataDir, randomBytes(32));
  app = await createEnclaveService({
    attestation: id.attestation,
    publishToken: "test-publish-token-0123456789",
    publish: () => Promise.reject(new Error("publish is not used here")),
    packs: { backend: store, apiKey: KEY },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("collectible packs in the enclave", () => {
  it.each(CASES)("POST /packs + /run on %s gives the committed %s (%s)", async (variant, file, overall) => {
    const { dir, manifest, files } = loadPack(variant);
    const form = new FormData();
    form.append("manifest", JSON.stringify(manifest));
    for (const [name, bytes] of files) form.append("files", new Blob([bytes as Uint8Array<ArrayBuffer>]), name);
    const up = await fetch(`${base}/packs`, { method: "POST", body: form });
    expect(up.status).toBe(201);
    const { pack_id, pack_secret } = (await up.json()) as { pack_id: string; pack_secret: string };

    const r = await fetch(`${base}/packs/${pack_id}/run`, { method: "POST" });
    expect(r.status).toBe(200);
    const raw = await r.text();
    const report = JSON.parse(raw) as Report;
    expect(report.overall).toBe(overall);

    // Byte-identical to an offline replay from the documents and the returned secret.
    const offline = runPipeline(await loadPackDir(fileURLToPath(dir)), {
      packId: pack_id,
      packSecret: Buffer.from(pack_secret, "hex"),
      codeHash: CODE_HASH,
    });
    expect(JSON.stringify(offline.report)).toBe(raw);

    // Only pack_id and the salted evidence_root depend on the (random) pack id and secret;
    // every other field is the committed fixture's.
    const expected = JSON.parse(fixtureText(file)) as Report;
    expect({ ...report, pack_id: FIXTURE_ID, evidence_root: expected.evidence_root }).toEqual(expected);

    const got = await fetch(`${base}/packs/${pack_id}/report`, { headers: { "x-api-key": KEY } });
    expect(await got.text()).toBe(raw);
  });

  it.each(CASES)("%s sealed with the fixture id and secret reproduces %s byte for byte over /report", async (variant, file) => {
    const { manifest, files } = loadPack(variant);
    // The HTTP routes only accept random pk_<hex> ids, so seed the enclave's own store with the
    // fixture's id and secret, run through the same backend, and read the sealed report back.
    const s = new SealedPackStore(mkdtempSync(join(dataDir, "fx-")), randomBytes(32));
    await s.create(FIXTURE_ID, manifest, FIXTURE_SECRET, files);
    const { report } = await runStoredPack(s, FIXTURE_ID, CODE_HASH);
    await s.saveReport(FIXTURE_ID, report);
    expect(JSON.stringify(await s.report(FIXTURE_ID), null, 2) + "\n").toBe(fixtureText(file));
  });
});
