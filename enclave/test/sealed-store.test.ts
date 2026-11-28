import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Manifest } from "@inquest/core";
import { runStoredPack } from "@inquest/evidence-api";
import { SealedPackStore, SealedStoreError, packKey, seal, unseal } from "../src/index.js";

const FIX = new URL("../../fixtures/", import.meta.url);
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "inquest-sealed-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function loadPack(variant: string): { manifest: Manifest; files: Map<string, Uint8Array> } {
  const dir = new URL(`packs/${variant}/`, FIX);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as Manifest;
  const files = new Map(manifest.files.map((f) => [f.name, new Uint8Array(readFileSync(new URL(f.name, dir)))] as const));
  return { manifest, files };
}

function allBytes(dir: string): Buffer[] {
  const out: Buffer[] = [];
  for (const e of readdirSync(dir, { recursive: true }) as string[]) {
    const p = join(dir, e);
    if (statSync(p).isFile()) out.push(readFileSync(p));
  }
  return out;
}

const ID = "pk_" + "a1".repeat(16);
const SECRET = Buffer.alloc(32, 9);

describe("sealed pack store", () => {
  it("round-trips manifest, secret, files and report", async () => {
    const s = new SealedPackStore(tmp(), randomBytes(32));
    const { manifest, files } = loadPack("clean");
    await s.create(ID, manifest, SECRET, files);
    expect(await s.manifest(ID)).toEqual(manifest);
    expect(Buffer.compare(await s.secret(ID), SECRET)).toBe(0);
    for (const [name, bytes] of files) expect(Buffer.compare(Buffer.from((await s.file(ID, name))!), Buffer.from(bytes))).toBe(0);
    expect(await s.file(ID, "not-uploaded.pdf")).toBeNull();
    expect(await s.report(ID)).toBeNull();
    expect(await s.manifest("pk_" + "00".repeat(16))).toBeNull();
    const { report } = await runStoredPack(s, ID, "ab".repeat(20));
    await s.saveReport(ID, report);
    expect(await s.report(ID)).toEqual(report);
  });

  it("stores ciphertext only: no PDF bytes, owner name, asset id or file names on disk", async () => {
    const dir = tmp();
    const s = new SealedPackStore(dir, randomBytes(32));
    const { manifest, files } = loadPack("clean");
    await s.create(ID, manifest, SECRET, files);
    const { report } = await runStoredPack(s, ID, "ab".repeat(20));
    await s.saveReport(ID, report);

    const owner = manifest.declared.owner;
    expect(owner.length).toBeGreaterThan(3);
    const needles = ["%PDF", owner, manifest.asset_id, ...manifest.files.map((f) => f.name), report.evidence_root, '"overall"'];
    const blobs = allBytes(dir);
    expect(blobs.length).toBe(files.size + 3); // files + secret + manifest + report
    for (const b of blobs) {
      for (const n of needles) expect(b.includes(Buffer.from(n, "utf8")), `found ${n} on disk`).toBe(false);
      expect(b.includes(SECRET)).toBe(false);
    }
    const names = readdirSync(join(dir, "packs", ID));
    expect(names.every((n) => /^[0-9a-f]{32}$/.test(n))).toBe(true);
  });

  it("detects tampered ciphertext", async () => {
    const dir = tmp();
    const s = new SealedPackStore(dir, randomBytes(32));
    const { manifest, files } = loadPack("clean");
    await s.create(ID, manifest, SECRET, files);
    const f = s.objectFile(ID, "secret");
    const b = readFileSync(f);
    b[20] = (b[20] ?? 0) ^ 1;
    writeFileSync(f, b);
    await expect(s.secret(ID)).rejects.toThrow(SealedStoreError);
    await expect(s.secret(ID)).rejects.toThrow(/failed authentication/);
  });

  it("detects an object moved to another name or pack (AAD binding)", async () => {
    const dir = tmp();
    const s = new SealedPackStore(dir, randomBytes(32));
    const { manifest, files } = loadPack("clean");
    await s.create(ID, manifest, SECRET, files);
    // swap: the sealed secret placed where the manifest belongs
    writeFileSync(s.objectFile(ID, "manifest"), readFileSync(s.objectFile(ID, "secret")));
    await expect(s.manifest(ID)).rejects.toThrow(/failed authentication/);

    // same key, other pack id in the AAD
    const key = Buffer.alloc(32, 3);
    const blob = seal(key, ID, "secret", SECRET);
    expect(Buffer.compare(unseal(key, ID, "secret", blob), SECRET)).toBe(0);
    expect(() => unseal(key, "pk_" + "b2".repeat(16), "secret", blob)).toThrow(/failed authentication/);
    expect(() => unseal(key, ID, "report", blob)).toThrow(/failed authentication/);
    expect(() => unseal(key, ID, "secret", blob.subarray(0, 20))).toThrow(/truncated/);
  });

  it("a different root key cannot read the data", async () => {
    const dir = tmp();
    const { manifest, files } = loadPack("clean");
    await new SealedPackStore(dir, randomBytes(32)).create(ID, manifest, SECRET, files);
    const other = new SealedPackStore(dir, randomBytes(32));
    // object names are keyed too, so the other key does not even find them
    expect(await other.manifest(ID)).toBeNull();
    await expect(other.secret(ID)).rejects.toThrow(/no sealed secret/);
  });

  it("a different root key fails authentication on the same object file", async () => {
    const root = randomBytes(32);
    const blob = seal(packKey(root, ID), ID, "secret", SECRET);
    expect(() => unseal(packKey(randomBytes(32), ID), ID, "secret", blob)).toThrow(/failed authentication/);
  });

  it("derives one key per pack, deterministically", () => {
    const root = Buffer.alloc(32, 1);
    expect(packKey(root, ID).equals(packKey(root, ID))).toBe(true);
    expect(packKey(root, ID).equals(packKey(root, "pk_" + "b2".repeat(16)))).toBe(false);
    expect(() => packKey(Buffer.alloc(31), ID)).toThrow(/32 bytes/);
  });

  it("rejects bad pack ids and bad root keys", () => {
    expect(() => new SealedPackStore(tmp(), randomBytes(16))).toThrow(/32 bytes/);
    const s = new SealedPackStore(tmp(), randomBytes(32));
    expect(() => s.objectFile("../etc", "x")).toThrow(/invalid pack id/);
  });
});

describe("pipeline determinism inside sealed storage", () => {
  it.each([
    ["clean", "report_pass.json"],
    ["tampered_owner", "report_fail_c02.json"],
  ])("fixtures/packs/%s with secret 0x07x32 reproduces fixtures/%s byte for byte", async (variant, fixture) => {
    const expected = readFileSync(new URL(fixture, FIX), "utf8");
    const codeHash = (JSON.parse(expected) as { code_hash: string }).code_hash;
    const s = new SealedPackStore(tmp(), randomBytes(32));
    const { manifest, files } = loadPack(variant);
    await s.create("pk_fixture", manifest, Buffer.alloc(32, 7), files);
    const { report } = await runStoredPack(s, "pk_fixture", codeHash);
    expect(JSON.stringify(report, null, 2) + "\n").toBe(expected);
    await s.saveReport("pk_fixture", report);
    expect(JSON.stringify(await s.report("pk_fixture"), null, 2) + "\n").toBe(expected);
  });
});

describe("verdict inputs stay out of the sealed env", () => {
  it("INQUEST_TRUST_ROOTS (C08 trust list) is not an allowed compose env name", async () => {
    const { assertEnvironmentAllowed } = await import("../src/index.js");
    expect(() => assertEnvironmentAllowed("    environment:\n      - INQUEST_TRUST_ROOTS\n")).toThrow(/not allow-listed/);
    expect(() => assertEnvironmentAllowed("    environment:\n      - INQUEST_CODE_HASH\n")).toThrow(/not allow-listed/);
  });
});
