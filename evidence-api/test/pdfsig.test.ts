// C08 verifier (pdfsig.ts): one in-memory test PKI, every failure mode, no network.
import { describe, it, expect, beforeAll } from "vitest";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderPdf } from "../src/pdf.js";
import { addPlaceholder, buildCms, embed, makeCert, prepare, signPdf, toPem, type CertSpec, type Signer } from "../src/pdfsign.js";
import {
  MAX_SIGNATURES, defaultTrustList, loadTrustList, parseTrustRoots, verifyPdfSignatures, type TrustList,
} from "../src/pdfsig.js";

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const secs = (s: string) => day(s).getTime() / 1000;
const AS_OF = secs("2026-11-28");
const rsa = (bits = 2048) => generateKeyPairSync("rsa", { modulusLength: bits });
const ec = (curve: string) => generateKeyPairSync("ec", { namedCurve: curve });

interface Ca { key: KeyObject; der: Buffer }
let root: Ca, otherRoot: Ca, trust: TrustList, pdf: Uint8Array, pdf2: Uint8Array;
let serial = 10;

function leaf(ca: Ca, o: Partial<CertSpec> & { key?: { publicKey: KeyObject; privateKey: KeyObject } } = {}): Signer {
  const k = o.key ?? rsa();
  const der = makeCert({
    cn: o.cn ?? "Synthetic Signer", serial: serial++, notBefore: o.notBefore ?? day("2026-01-01"),
    notAfter: o.notAfter ?? day("2030-01-01"), publicKey: k.publicKey, ca: o.ca ?? false,
    keyUsage: o.keyUsage, issuer: ca,
  });
  return { key: k.privateKey, certs: [der] };
}
function mkRoot(cn: string, from = "2026-01-01", to = "2036-01-01"): Ca {
  const k = rsa();
  return { key: k.privateKey, der: makeCert({ cn, serial: serial++, notBefore: day(from), notAfter: day(to), publicKey: k.publicKey, ca: true, signingKey: k.privateKey }) };
}
const verify = (b: Uint8Array, t = trust, asOf = AS_OF) => verifyPdfSignatures(b, t, asOf);
const one = (b: Uint8Array, t = trust, asOf = AS_OF) => {
  const r = verify(b, t, asOf);
  expect(r).toHaveLength(1);
  return r[0];
};

beforeAll(async () => {
  root = mkRoot("Test Root CA");
  otherRoot = mkRoot("Other Root CA");
  trust = parseTrustRoots(toPem(root.der), "test");
  pdf = await renderPdf("Title Extract (TEST)", { Owner: "Shakti Holdings Pvt Ltd" });
  pdf2 = await renderPdf("Valuation Report (TEST)", { Owner: "Shakti Holdings Pvt Ltd" });
});

describe("valid signatures", () => {
  it("RSA PKCS#1 v1.5, SHA-256, ETSI.CAdES.detached", async () => {
    const { bytes } = await signPdf(pdf, leaf(root, { cn: "Synthetic Land Registry" }));
    expect(one(bytes)).toEqual({ valid: true, reason: "ok", signer_cn: "Synthetic Land Registry", sub_filter: "ETSI.CAdES.detached" });
  });
  it("RSA-PSS with SHA-384, adbe.pkcs7.detached", async () => {
    const { bytes } = await signPdf(pdf, leaf(root), { scheme: "pss", hash: "sha384", subFilter: "adbe.pkcs7.detached" });
    expect(one(bytes)).toMatchObject({ valid: true, sub_filter: "adbe.pkcs7.detached" });
  });
  it("ECDSA P-256 with SHA-256", async () => {
    const { bytes } = await signPdf(pdf, leaf(root, { key: ec("P-256") }));
    expect(one(bytes)).toMatchObject({ valid: true, reason: "ok" });
  });
  it("ECDSA P-384 with SHA-512 digest", async () => {
    const { bytes } = await signPdf(pdf, leaf(root, { key: ec("P-384") }), { hash: "sha512" });
    expect(one(bytes)).toMatchObject({ valid: true });
  });
  it("chain through an embedded intermediate CA", async () => {
    const im = leaf(root, { cn: "Issuing CA", ca: true });
    const s = leaf({ key: im.key, der: Buffer.from(im.certs[0]) }, { cn: "Synthetic Valuer" });
    const { bytes } = await signPdf(pdf, { key: s.key, certs: [s.certs[0], im.certs[0]] });
    expect(one(bytes)).toMatchObject({ valid: true, signer_cn: "Synthetic Valuer" });
  });
  it("signer without a keyUsage extension is accepted", async () => {
    const { bytes } = await signPdf(pdf, leaf(root, { keyUsage: null }));
    expect(one(bytes).valid).toBe(true);
  });
  it("uses as_of, never the wall clock: a cert that expired years ago is valid at an old as_of", async () => {
    const oldRoot = mkRoot("Old Root", "2019-01-01", "2022-01-01");
    const s = leaf(oldRoot, { notBefore: day("2019-06-01"), notAfter: day("2020-06-01") });
    const { bytes } = await signPdf(pdf, s);
    const t = parseTrustRoots(toPem(oldRoot.der));
    expect(one(bytes, t, secs("2020-01-01")).valid).toBe(true);
    expect(one(bytes, t, AS_OF).reason).toMatch(/not valid at as_of 2026-11-28/);
  });
  it("is deterministic: same bytes and signer, same output; verification is pure", async () => {
    const s = leaf(root);
    const a = await signPdf(pdf, s), b = await signPdf(pdf, s);
    expect(a.bytes.equals(b.bytes)).toBe(true);
    expect(verify(a.bytes)).toEqual(verify(a.bytes));
  });
});

describe("invalid signatures", () => {
  it("bytes appended after signing", async () => {
    const { bytes } = await signPdf(pdf, leaf(root, { cn: "Synthetic Insurer" }));
    const r = one(Buffer.concat([bytes, Buffer.from("\n%edit\n")]));
    expect(r).toMatchObject({ valid: false, signer_cn: "Synthetic Insurer" });
    expect(r.reason).toMatch(/^modified after signing: 7 bytes/);
  });
  it("incremental update after signing", async () => {
    const { bytes } = await signPdf(pdf, leaf(root));
    const startxref = bytes.lastIndexOf("startxref");
    const prev = Number(/startxref\s+(\d+)/.exec(bytes.toString("latin1", startxref))![1]);
    const at = bytes.length + 1;
    const obj = "99 0 obj\n<< /Owner (Someone Else) >>\nendobj\n";
    const upd = `\n${obj}xref\n99 1\n${String(at).padStart(10, "0")} 00000 n \ntrailer\n<< /Size 100 /Prev ${prev} >>\nstartxref\n${at + obj.length}\n%%EOF\n`;
    const r = one(Buffer.concat([bytes, Buffer.from(upd)]));
    expect(r.valid).toBe(false);
    expect(r.reason).toMatch(/^modified after signing/);
  });
  it("Contents taken from another document (wrong messageDigest)", async () => {
    const s = leaf(root);
    const other = await signPdf(pdf2, s);
    const forged = embed(prepare(await addPlaceholder(pdf)), other.cms);
    expect(one(forged).reason).toMatch(/messageDigest does not match the sha256/);
  });
  it("a signed byte changed", async () => {
    const { bytes } = await signPdf(pdf, leaf(root));
    const t = Buffer.from(bytes);
    const i = t.indexOf("/Producer");
    expect(i).toBeGreaterThan(0);
    t[i + 1] = "p".charCodeAt(0); // inside the first signed range
    expect(one(t).reason).toMatch(/messageDigest does not match/);
  });
  it("signature value tampered", async () => {
    const s = leaf(root);
    const p = prepare(await addPlaceholder(pdf));
    const cms = buildCms(p.ranges, s);
    // The RSA signature is the last 256 bytes of the CMS: flip one.
    cms[cms.length - 5] ^= 0xff;
    expect(one(embed(p, cms)).reason).toBe("signature does not verify with the signer certificate");
  });
  it("signed by a CA that is not in the trust list", async () => {
    const { bytes } = await signPdf(pdf, leaf(otherRoot, { cn: "Synthetic Valuer" }));
    const r = one(bytes);
    expect(r).toMatchObject({ valid: false, signer_cn: "Synthetic Valuer" });
    expect(r.reason).toMatch(/^untrusted/);
  });
  it("empty trust list: nothing is trusted", async () => {
    const { bytes } = await signPdf(pdf, leaf(root));
    expect(one(bytes, parseTrustRoots("", "empty")).reason).toMatch(/^untrusted/);
  });
  it("signer certificate expired at as_of", async () => {
    const { bytes } = await signPdf(pdf, leaf(root, { cn: "Expired", notBefore: day("2026-01-01"), notAfter: day("2026-06-30") }));
    expect(one(bytes).reason).toBe('certificate "Expired" not valid at as_of 2026-11-28');
  });
  it("signer certificate not yet valid at as_of", async () => {
    const { bytes } = await signPdf(pdf, leaf(root, { cn: "Future", notBefore: day("2027-01-01") }));
    expect(one(bytes).reason).toMatch(/"Future" not valid at as_of/);
  });
  it("root expired at as_of", async () => {
    const r = mkRoot("Short Root", "2026-01-01", "2026-06-01");
    const { bytes } = await signPdf(pdf, leaf(r));
    expect(one(bytes, parseTrustRoots(toPem(r.der))).reason).toMatch(/"Short Root" not valid at as_of/);
  });
  it("signer keyUsage without digitalSignature or nonRepudiation", async () => {
    const { bytes } = await signPdf(pdf, leaf(root, { keyUsage: 0x20 /* keyEncipherment */ }));
    expect(one(bytes).reason).toMatch(/lacks digitalSignature\/nonRepudiation/);
  });
  it("intermediate that is not a CA", async () => {
    const im = leaf(root, { cn: "Not A CA", ca: false });
    const s = leaf({ key: im.key, der: Buffer.from(im.certs[0]) });
    const { bytes } = await signPdf(pdf, { key: s.key, certs: [s.certs[0], im.certs[0]] });
    expect(one(bytes).reason).toBe('issuer "Not A CA" is not a CA');
  });
  it("RSA key below 2048 bits", async () => {
    const { bytes } = await signPdf(pdf, leaf(root, { key: rsa(1024) }));
    expect(one(bytes).reason).toMatch(/1024 bits is below 2048/);
  });
  it("EC curve other than P-256/P-384", async () => {
    const { bytes } = await signPdf(pdf, leaf(root, { key: ec("secp256k1") }));
    expect(one(bytes).reason).toMatch(/unsupported EC curve/);
  });
  it("signer certificate not embedded", async () => {
    const s = leaf(root);
    const p = prepare(await addPlaceholder(pdf));
    const other = leaf(root);
    const cms = buildCms(p.ranges, { key: s.key, certs: [s.certs[0]] });
    // Re-build with the signer's sid but a different embedded certificate.
    const swapped = Buffer.from(cms.toString("hex").replace(Buffer.from(s.certs[0]).toString("hex"), Buffer.from(other.certs[0]).toString("hex")), "hex");
    expect(one(embed(p, swapped)).reason).toBe("signer certificate is not embedded in the CMS");
  });
  it("unsupported SubFilter", async () => {
    const { bytes } = await signPdf(pdf, leaf(root), { subFilter: "adbe.x509.rsa_sha1" });
    expect(one(bytes).reason).toBe("unsupported /SubFilter adbe.x509.rsa_sha1");
  });
  it("/Type other than /Sig", async () => {
    const { bytes } = await signPdf(pdf, leaf(root));
    const t = Buffer.from(bytes.toString("latin1").replace("/Type /Sig", "/Type /Xig"), "latin1");
    expect(one(t).reason).toBe("signature dictionary /Type /Xig is not /Sig");
  });
});

describe("ByteRange and structure", () => {
  const withByteRange = async (f: (b: number, c: number, d: number) => string) => {
    const { bytes } = await signPdf(pdf, leaf(root));
    const s = bytes.toString("latin1");
    const m = /\/ByteRange \[0 (\d+) (\d+) (\d+)\] */.exec(s)!;
    const rep = `/ByteRange ${f(+m[1], +m[2], +m[3])}`.padEnd(m[0].length, " ");
    expect(rep.length).toBe(m[0].length);
    return Buffer.from(s.replace(m[0], rep), "latin1");
  };
  it("must start at 0", async () => {
    expect(one(await withByteRange((b, c, d) => `[1 ${b - 1} ${c} ${d}]`)).reason).toBe("ByteRange starts at 1, not 0");
  });
  it("gap must be exactly the Contents string", async () => {
    expect(one(await withByteRange((b, c, d) => `[0 ${b + 2} ${c} ${d}]`)).reason).toBe("ByteRange gap is not exactly the /Contents hex string");
  });
  it("must not extend past the end of the file", async () => {
    expect(one(await withByteRange((b, c, d) => `[0 ${b} ${c} ${d + 5}]`)).reason).toBe("ByteRange extends past end of file");
  });
  it("must be four integers", async () => {
    expect(one(await withByteRange((b, c) => `[0 ${b} ${c}]`)).reason).toBe("/ByteRange is not four integers");
    expect(one(await withByteRange((b, c, d) => `[0 ${b} -${c} ${d}]`)).reason).toBe("/ByteRange is not four integers");
  });
  it("unsigned PDF has no signatures", () => {
    expect(verify(pdf)).toEqual([]);
  });
  it(`caps the number of signatures at ${MAX_SIGNATURES}`, () => {
    const many = Buffer.from("%PDF-1.7\n" + "1 0 obj << /ByteRange [0 1 2 3] >> endobj\n".repeat(20));
    const r = verify(many);
    expect(r).toHaveLength(MAX_SIGNATURES + 1);
    expect(r.at(-1)!.reason).toBe(`more than ${MAX_SIGNATURES} signatures`);
  });
});

describe("malformed input never throws", () => {
  it("garbage CMS in Contents", async () => {
    const p = prepare(await addPlaceholder(pdf));
    expect(one(embed(p, Buffer.from("not a cms at all"))).valid).toBe(false);
    expect(one(embed(p, Buffer.from([0x30, 0x82, 0xff, 0xff, 0x06]))).valid).toBe(false);
    expect(one(p.bytes).valid).toBe(false); // all-zero Contents
  });
  it("non-hex Contents and odd lengths", async () => {
    const { bytes } = await signPdf(pdf, leaf(root));
    const t = Buffer.from(bytes);
    t[t.indexOf("/Contents <") + 12] = "Z".charCodeAt(0);
    expect(one(t).reason).toBe("/Contents is not a plain hex string");
  });
  it("truncated and mutated signed PDFs (deterministic fuzz)", async () => {
    const { bytes } = await signPdf(pdf, leaf(root));
    let x = 12345;
    const rnd = (n: number) => ((x = (x * 1103515245 + 12345) & 0x7fffffff), x % n);
    for (let i = 0; i < 300; i++) {
      const t = Buffer.from(bytes);
      if (i % 3 === 0) {
        const cut = rnd(t.length);
        expect(() => verify(t.subarray(0, cut))).not.toThrow();
        continue;
      }
      for (let k = 0; k < 1 + rnd(8); k++) t[rnd(t.length)] = rnd(256);
      const r = verify(t);
      for (const s of r) expect(typeof s.reason).toBe("string");
    }
  });
  it("random bytes and ByteRange-only junk", () => {
    expect(verify(Buffer.from("/ByteRange"))).toHaveLength(1);
    expect(verify(Buffer.from("/ByteRange [0 0 0 0]"))[0].valid).toBe(false);
    expect(verify(new Uint8Array(0))).toEqual([]);
  });
});

describe("trust list", () => {
  it("parses a bundle with banner text and several roots", () => {
    const t = parseTrustRoots(`# comment\n${toPem(root.der)}\nmore text\n${toPem(otherRoot.der)}`, "bundle");
    expect(t.roots.map((r) => r.cn)).toEqual(["Test Root CA", "Other Root CA"]);
  });
  it("rejects a bundle with a bad certificate", () => {
    expect(() => parseTrustRoots("-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n", "bad")).toThrow(/bad: certificate 1/);
    expect(() => parseTrustRoots("-----BEGIN CERTIFICATE-----\n!!\n-----END CERTIFICATE-----\n", "bad")).toThrow(/bad base64/);
    expect(() => parseTrustRoots("-----BEGIN CERTIFICATE-----\nAAAA\n", "bad")).toThrow(/unterminated/);
  });
  it("loads a file; the committed default is the synthetic fixtures/trust/roots.pem", () => {
    const dir = mkdtempSync(join(tmpdir(), "inquest-trust-"));
    const f = join(dir, "roots.pem");
    writeFileSync(f, toPem(otherRoot.der));
    expect(loadTrustList(f).roots.map((r) => r.cn)).toEqual(["Other Root CA"]);
    expect(defaultTrustList().roots.map((r) => r.cn)).toEqual(["Synthetic Test Root CA"]);
    expect(() => loadTrustList(join(dir, "missing.pem"))).toThrow();
  });
  it("the runtime trust list is the committed file only: INQUEST_TRUST_ROOTS is ignored (code_hash covers it)", () => {
    const dir = mkdtempSync(join(tmpdir(), "inquest-trust-"));
    const f = join(dir, "roots.pem");
    writeFileSync(f, toPem(otherRoot.der));
    const before = process.env.INQUEST_TRUST_ROOTS;
    process.env.INQUEST_TRUST_ROOTS = f;
    try {
      expect(defaultTrustList().roots.map((r) => r.cn)).toEqual(["Synthetic Test Root CA"]);
    } finally {
      if (before === undefined) delete process.env.INQUEST_TRUST_ROOTS;
      else process.env.INQUEST_TRUST_ROOTS = before;
    }
  });
  it("the committed test issuers chain to the committed root", () => {
    const certs = loadTrustList("fixtures/trust/certs/valuer.pem").roots;
    expect(certs[0].cn).toBe("Synthetic Valuer");
    expect(certs[0].x509.verify(defaultTrustList().roots[0].x509.publicKey)).toBe(true);
  });
});
