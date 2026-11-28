// C08 on collectible packs: unsigned packs omit C08 (reports byte-identical to the committed
// collectible fixtures); packs signed in memory by a test PKI (no keys on disk) verify or fail.
import { describe, it, expect, beforeAll } from "vitest";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sha256, hex } from "@inquest/core";
import { ingest, loadPackDir, parseManifest, type Pack } from "../src/ingest.js";
import { runPipeline } from "../src/pipeline.js";
import { SIGNED_DOCS, c08 } from "../src/c08.js";
import { addPlaceholder, embed, makeCert, prepare, signPdf, toPem, type Signer } from "../src/pdfsign.js";
import { parseTrustRoots, type TrustList } from "../src/pdfsig.js";

const FIX = new URL("../../fixtures/", import.meta.url);
const CLEAN = new URL("collectibles/cindermaw/clean/", FIX);
const OPTS = { packId: "pk_fixture", packSecret: Buffer.alloc(32, 7), codeHash: "abc1234" };
const day = (s: string) => new Date(`${s}T00:00:00Z`);

interface Ca { key: KeyObject; der: Buffer }
let serial = 100;
function mkRoot(cn: string): Ca {
  const k = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { key: k.privateKey, der: makeCert({ cn, serial: serial++, notBefore: day("2026-01-01"), notAfter: day("2036-01-01"), publicKey: k.publicKey, ca: true, signingKey: k.privateKey }) };
}
function leaf(ca: Ca, cn: string): Signer {
  const k = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const der = makeCert({ cn, serial: serial++, notBefore: day("2026-01-01"), notAfter: day("2030-01-01"), publicKey: k.publicKey, ca: false, issuer: ca });
  return { key: k.privateKey, certs: [der] };
}

let trust: TrustList;
let signers: Record<string, Signer>;
let rawManifest: { files: { name: string; doc_type: string; sha256: string }[] } & Record<string, unknown>;
const original = (name: string) => new Uint8Array(readFileSync(new URL(name, CLEAN)));

/** The clean cindermaw pack with `edit` applied to selected files; manifest hashes follow the new bytes. */
async function pack(edit: (name: string, doc: string, bytes: Uint8Array) => Promise<Uint8Array>): Promise<Pack> {
  const bytes = new Map<string, Uint8Array>();
  const files = [];
  for (const f of rawManifest.files) {
    const b = await edit(f.name, f.doc_type, original(f.name));
    bytes.set(f.name, b);
    files.push({ ...f, sha256: hex(sha256(b)) });
  }
  return ingest(parseManifest({ ...rawManifest, files }), async (n) => bytes.get(n) ?? null, trust);
}
const signAll = (name: string, doc: string, b: Uint8Array) =>
  signers[doc] ? signPdf(b, signers[doc]).then((r) => new Uint8Array(r.bytes)) : Promise.resolve(b);

beforeAll(() => {
  const root = mkRoot("Test Collectibles Root");
  trust = parseTrustRoots(toPem(root.der), "test");
  signers = {
    grading_certificate: leaf(root, "Synthetic Grader"),
    vault_receipt: leaf(root, "Synthetic Vault Custodian"),
    vault_insurance: leaf(root, "Synthetic Vault Insurer"),
  };
  rawManifest = JSON.parse(readFileSync(new URL("manifest.json", CLEAN), "utf8"));
});

describe("C08 on collectibles", () => {
  it("collectible expects grading_certificate, vault_receipt and vault_insurance", () => {
    expect(SIGNED_DOCS.collectible).toEqual(["grading_certificate", "vault_receipt", "vault_insurance"]);
    for (const t of SIGNED_DOCS.collectible) expect(rawManifest.files.map((f) => f.doc_type)).toContain(t);
  });

  it("unsigned collectible packs omit C08; reports are byte-identical to the committed fixtures", async () => {
    for (const [v, f] of [["collectibles/cindermaw/clean", "report_collectible_pass.json"], ["collectibles/cindermaw/forged_slab", "report_collectible_fail_c03.json"]]) {
      const p = await loadPackDir(fileURLToPath(new URL(v, FIX)));
      expect(c08(p)).toMatchObject({ status: "not_checked", detail: "No signatures on grading_certificate, vault_receipt, vault_insurance" });
      const committed = readFileSync(new URL(f, FIX), "utf8");
      const fresh = runPipeline(p, { ...OPTS, codeHash: JSON.parse(committed).code_hash }).report;
      expect(fresh.checks.map((c) => c.id)).toEqual(["C01", "C02", "C03", "C04", "C05", "C06", "C07"]);
      expect(JSON.stringify(fresh, null, 2) + "\n").toBe(committed);
    }
  });

  it("all three issuer documents signed by trusted issuers -> C08 verified, PASS, bitmap 255", async () => {
    const { report } = runPipeline(await pack(signAll), OPTS);
    expect(report.overall).toBe("PASS");
    expect(report.tier).toBe(3);
    expect(report.checks_bitmap).toBe(255);
    expect(report.checks.at(-1)).toEqual({
      id: "C08", name: "pdf_signatures", status: "verified", tier: 1, required: false,
      detail: 'grading_certificate.pdf: valid, signer CN="Synthetic Grader"; vault_receipt.pdf: valid, signer CN="Synthetic Vault Custodian"; '
        + 'vault_insurance.pdf: valid, signer CN="Synthetic Vault Insurer"',
    });
  });

  it("a tampered signature on the grading certificate -> C08 failed, overall FAIL", async () => {
    const p = await pack(async (name, doc, b) => {
      if (doc !== "grading_certificate") return signAll(name, doc, b);
      const { cms } = await signPdf(b, signers[doc]);
      const bad = Buffer.from(cms);
      bad[bad.length - 1] ^= 0x01; // last byte of the SignerInfo signature value
      return new Uint8Array(embed(prepare(await addPlaceholder(b)), bad));
    });
    const { report } = runPipeline(p, OPTS);
    expect(report.overall).toBe("FAIL");
    expect(report.checks_bitmap).toBe(127);
    for (const c of report.checks) expect([c.id, c.status]).toEqual([c.id, c.id === "C08" ? "failed" : "verified"]);
    expect(report.checks.at(-1)!.detail).toContain("grading_certificate.pdf: invalid");
  });

  it("signed under a CA not in the trust list -> C08 failed", async () => {
    const stranger = leaf(mkRoot("Other Root"), "Synthetic Grader");
    const p = await pack(async (name, doc, b) =>
      doc === "vault_receipt" ? new Uint8Array((await signPdf(b, stranger)).bytes) : signAll(name, doc, b));
    expect(c08(p)).toMatchObject({ status: "failed", detail: expect.stringMatching(/vault_receipt\.pdf: invalid \(untrusted/) });
  });

  it("only some issuer documents signed -> manual_review, overall PASS", async () => {
    const p = await pack(async (name, doc, b) => (doc === "vault_insurance" ? b : signAll(name, doc, b)));
    const { report } = runPipeline(p, OPTS);
    expect(report.checks.at(-1)).toMatchObject({ id: "C08", status: "manual_review", detail: expect.stringContaining("vault_insurance.pdf: unsigned") });
    expect(report.overall).toBe("PASS");
    expect(report.checks_bitmap).toBe(127);
  });
});
