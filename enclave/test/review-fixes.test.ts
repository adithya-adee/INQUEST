// Tests for PR #7 review findings: certificate roles / pathLen, QE identity,
// TD DEBUG, MRTD/RTMR pins, measured compose, URL joining.
import { readFileSync } from "node:fs";
import { createHash, sign, X509Certificate } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { fromHex, toHex } from "@inquest/publisher";
import {
  DEFAULT_QE_IDENTITIES,
  DEV_QE_IDENTITY,
  DEV_ROOT_NAME,
  INTEL_TDX_QE_IDENTITY,
  KU_DIGITAL_SIGNATURE,
  KU_KEY_CERT_SIGN,
  OFFSETS,
  PCK_CA_NAME,
  PCK_NAME,
  QE_ATTRIBUTES_OFFSET,
  QE_REPORT_LEN,
  SIG_DATA_OFFSET,
  assertMeasuredCompose,
  certConstraints,
  chainRolesProblem,
  createIdentity,
  docHash,
  httpQuoteSigner,
  joinUrl,
  parseQeCertData,
  parseQeIdentities,
  parseTdxQuote,
  renderCompose,
  signQuote,
  issueCert,
  verifyAttestation,
  verifyQuoteChain,
  type Attestation,
  type DevPki,
  type IssueOptions,
  type VerifyReport,
} from "../src/index.js";
import { CODE_HASH, DEV_ROOTS, PKI, SIM_QUOTE, memoryQe, mockDstack } from "./helpers.js";

const now = new Date();
const later = new Date(now.getTime() + 365 * 86_400_000);
const failed = (r: { checks: { name: string; ok: boolean }[] }) => r.checks.filter((c) => !c.ok).map((c) => c.name);

function cert(o: Partial<IssueOptions> & Pick<IssueOptions, "subject" | "subjectKey" | "issuer" | "issuerKey" | "ca">) {
  return new X509Certificate(issueCert({ notBefore: new Date(now.getTime() - 60_000), notAfter: later, ...o }));
}
const leafAs = (o: Partial<IssueOptions>) =>
  cert({ subject: PCK_NAME, subjectKey: PKI.pck.key, issuer: PCK_CA_NAME, issuerKey: PKI.pckCa.key, ca: false, ...o });
const caAs = (o: Partial<IssueOptions>) =>
  cert({ subject: PCK_CA_NAME, subjectKey: PKI.pckCa.key, issuer: DEV_ROOT_NAME, issuerKey: PKI.root.key, ca: true, pathLen: 0, ...o });

describe("DER constraints reader", () => {
  it("reads basicConstraints and keyUsage of the dev chain", () => {
    const root = certConstraints(PKI.root.cert);
    expect(root).toMatchObject({ hasBasicConstraints: true, ca: true, pathLen: 1 });
    expect(root.keyUsage?.has(KU_KEY_CERT_SIGN)).toBe(true);
    expect(certConstraints(PKI.pckCa.cert)).toMatchObject({ ca: true, pathLen: 0 });
    const leaf = certConstraints(PKI.pck.cert);
    expect(leaf).toMatchObject({ hasBasicConstraints: true, ca: false });
    expect(leaf.pathLen).toBeUndefined();
    expect([...leaf.keyUsage!]).toEqual([KU_DIGITAL_SIGNATURE]);
  });

  it("reads Intel's chain from the captured quote", () => {
    const pem = parseQeCertData(parseTdxQuote(SIM_QUOTE)).pckChainPem;
    const [leaf, platformCa, root] = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)!.map((p) => new X509Certificate(p));
    expect(certConstraints(leaf!).ca).toBe(false);
    expect(certConstraints(leaf!).keyUsage?.has(KU_DIGITAL_SIGNATURE)).toBe(true);
    expect(certConstraints(platformCa!)).toMatchObject({ ca: true, pathLen: 0 });
    expect(certConstraints(root!)).toMatchObject({ ca: true, pathLen: 1 });
  });
});

describe("certificate roles (finding 4)", () => {
  const good = [PKI.pck.cert, PKI.pckCa.cert, PKI.root.cert];

  it("accepts the dev chain", () => {
    expect(chainRolesProblem(good)).toBeNull();
  });

  it.each([
    ["leaf is a CA", () => [leafAs({ ca: true }), PKI.pckCa.cert, PKI.root.cert], /leaf .* is a CA/],
    ["leaf without keyUsage", () => [leafAs({ keyUsage: "omit" }), PKI.pckCa.cert, PKI.root.cert], /lacks digitalSignature/],
    ["leaf with only CA key usages", () => [leafAs({ keyUsage: "ca" }), PKI.pckCa.cert, PKI.root.cert], /lacks digitalSignature/],
    ["intermediate not a CA", () => [PKI.pck.cert, caAs({ ca: false }), PKI.root.cert], /lacks basicConstraints CA:TRUE/],
    ["intermediate without keyCertSign", () => [PKI.pck.cert, caAs({ keyUsage: "leaf" }), PKI.root.cert], /lacks keyCertSign/],
  ])("rejects: %s", (_n, chain, re) => {
    expect(chainRolesProblem(chain())).toMatch(re);
  });

  it("enforces pathLen: a pathLen-0 CA cannot sit above another intermediate", () => {
    const deep = cert({ subject: { cn: "deep CA", o: "x" }, subjectKey: PKI.attestationKey, issuer: PCK_CA_NAME, issuerKey: PKI.pckCa.key, ca: true });
    const leaf = cert({ subject: PCK_NAME, subjectKey: PKI.pck.key, issuer: { cn: "deep CA", o: "x" }, issuerKey: PKI.attestationKey, ca: false });
    expect(chainRolesProblem([leaf, deep, PKI.pckCa.cert, PKI.root.cert])).toMatch(/pathLen 0 < 1/);
    // with a roomier intermediate the check moves up: the root (pathLen 1) now has 2 intermediates below
    const roomy = caAs({ pathLen: 1 });
    expect(chainRolesProblem([leaf, deep, roomy, PKI.root.cert])).toMatch(/INQUEST local dev root pathLen 1 < 2/);
  });

  it("fails the quote chain end to end when the PCK leaf is a CA", () => {
    const pki: DevPki = { ...PKI, pck: { cert: leafAs({ ca: true }), key: PKI.pck.key } };
    const r = verifyQuoteChain(parseTdxQuote(signQuote(pki, SIM_QUOTE)), DEV_ROOTS);
    expect(failed(r)).toEqual(["certificate roles (leaf non-CA + digitalSignature; CA + pathLen)"]);
  });
});

describe("QE identity (finding 4)", () => {
  const signed = signQuote(PKI, SIM_QUOTE);

  it("the dev QE matches DEV_QE_IDENTITY by default", () => {
    const r = verifyQuoteChain(parseTdxQuote(signed), DEV_ROOTS);
    expect(failed(r)).toEqual([]);
    expect(r.checks.find((c) => c.name.startsWith("QE identity"))?.detail).toBe("INQUEST local dev QE");
  });

  it("fails when only Intel's QE identity is allowed", () => {
    const r = verifyQuoteChain(parseTdxQuote(signed), DEV_ROOTS, undefined, [INTEL_TDX_QE_IDENTITY]);
    expect(failed(r)).toEqual(["QE identity (MRSIGNER, ISVPRODID) is expected"]);
  });

  it("the captured Intel quote matches INTEL_TDX_QE_IDENTITY and not the dev one", () => {
    const q = parseTdxQuote(SIM_QUOTE);
    const root = parseQeCertData(q).pckChainPem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)!.at(-1)!;
    const roots = [{ name: "Intel SGX Root CA", fingerprint: `sha256:${createHash("sha256").update(new X509Certificate(root).raw).digest("hex")}`, cert: new X509Certificate(root) }];
    const at = new Date("2026-11-28T00:00:00Z");
    const intel = verifyQuoteChain(q, roots, at);
    expect(intel.checks.find((c) => c.name.startsWith("QE identity"))).toMatchObject({ ok: true, detail: "Intel TDX QE" });
    expect(failed(verifyQuoteChain(q, roots, at, [DEV_QE_IDENTITY]))).toContain("QE identity (MRSIGNER, ISVPRODID) is expected");
  });

  it("fails for a debug QE (ATTRIBUTES.DEBUG set, QE report re-signed)", () => {
    const b = signed.slice();
    const qeAt = SIG_DATA_OFFSET + 134;
    b[qeAt + QE_ATTRIBUTES_OFFSET] = (b[qeAt + QE_ATTRIBUTES_OFFSET] ?? 0) | 0x02;
    const sig = sign("sha256", b.subarray(qeAt, qeAt + QE_REPORT_LEN), { key: PKI.pck.key, dsaEncoding: "ieee-p1363" });
    b.set(sig, qeAt + QE_REPORT_LEN);
    expect(failed(verifyQuoteChain(parseTdxQuote(b), DEV_ROOTS))).toEqual(["QE is not a debug enclave"]);
  });

  it("parses --qe-identity specs", () => {
    expect(parseQeIdentities("dev,intel")).toEqual([DEV_QE_IDENTITY, INTEL_TDX_QE_IDENTITY]);
    expect(parseQeIdentities(`${"ab".repeat(32)}:7`)[0]).toMatchObject({ mrsigner: "ab".repeat(32), isvprodid: 7 });
    expect(() => parseQeIdentities("nope")).toThrow(/bad QE identity/);
    expect(() => parseQeIdentities(`${"ab".repeat(32)}:70000`)).toThrow(/bad QE identity/);
    expect(DEFAULT_QE_IDENTITIES).toEqual([DEV_QE_IDENTITY, INTEL_TDX_QE_IDENTITY]);
  });
});

describe("TD DEBUG and register pins (finding 2)", () => {
  let A: Attestation;
  beforeAll(async () => {
    A = (await createIdentity(mockDstack().client, CODE_HASH, { qe: memoryQe })).attestation;
  });
  const reg = (v: VerifyReport, n: string) => v.registers!.find((r) => r.name === n)!;

  it("parses td_attributes; the captured quote is not a debug TD", () => {
    const q = parseTdxQuote(SIM_QUOTE);
    expect(toHex(q.tdAttributes)).toBe("0000001000000000");
    expect(q.debug).toBe(false);
  });

  it("fails closed on a debug TD even when everything is properly signed", () => {
    const raw = fromHex(A.quote_hex);
    raw[OFFSETS.tdAttributes] = (raw[OFFSETS.tdAttributes] ?? 0) | 1;
    const resigned = signQuote(PKI, raw);
    const v = verifyAttestation({ ...A, quote_hex: toHex(resigned), doc_hash_hex: toHex(docHash(resigned)) }, { trustRoots: DEV_ROOTS });
    expect(v.ok).toBe(false);
    expect(failed(v)).toEqual(["TD is not in DEBUG mode (TDATTRIBUTES bit 0)"]);
  });

  it("reports MRTD and RTMR0-3 and marks them not pinned by default", () => {
    const v = verifyAttestation(A, { trustRoots: DEV_ROOTS });
    expect(v.registers!.map((r) => r.name)).toEqual(["MRTD", "RTMR0", "RTMR1", "RTMR2", "RTMR3"]);
    expect(v.registers!.every((r) => r.expected === undefined)).toBe(true);
    expect(v.checks.some((c) => c.name.endsWith("= expected value"))).toBe(false);
  });

  it("checks pinned MRTD and RTMR0-2 when given", () => {
    const v0 = verifyAttestation(A, { trustRoots: DEV_ROOTS });
    const expect_ = {
      mrtd: reg(v0, "MRTD").hex,
      rtmr0: reg(v0, "RTMR0").hex,
      rtmr1: reg(v0, "RTMR1").hex.toUpperCase(),
      rtmr2: reg(v0, "RTMR2").hex,
    };
    const ok = verifyAttestation(A, { trustRoots: DEV_ROOTS, expect: expect_ });
    expect(failed(ok)).toEqual([]);
    expect(ok.checks.filter((c) => c.name.endsWith("= expected value")).map((c) => c.name)).toEqual([
      "MRTD = expected value",
      "RTMR0 = expected value",
      "RTMR1 = expected value",
      "RTMR2 = expected value",
    ]);
    const bad = verifyAttestation(A, { trustRoots: DEV_ROOTS, expect: { ...expect_, rtmr1: "00".repeat(48) } });
    expect(failed(bad)).toEqual(["RTMR1 = expected value"]);
  });
});

describe("measured compose (finding 1)", () => {
  const template = readFileSync(new URL("../docker-compose.yml", import.meta.url), "utf8");
  const ref = `ghcr.io/inquest/inquest-enclave@sha256:${"ab".repeat(32)}`;

  it("the committed template takes nothing from env and is not deployable as-is", () => {
    expect(template).not.toMatch(/\$\{/);
    expect(template).not.toMatch(/^\s*build:/m);
    expect(() => assertMeasuredCompose(template)).toThrow(/placeholder/);
  });

  it("renders a literal digest", () => {
    const out = renderCompose(template, ref);
    expect(out).toContain(`image: ${ref}\n`);
    expect(assertMeasuredCompose(out)).toBe(ref);
  });

  it.each([
    ["a tag", "ghcr.io/inquest/inquest-enclave:latest"],
    ["env interpolation", "${INQUEST_ENCLAVE_IMAGE}"],
    ["a short digest", "inquest-enclave@sha256:abcd"],
  ])("refuses %s as the image", (_n, bad) => {
    expect(() => renderCompose(template, bad)).toThrow(/name@sha256/);
  });

  it.each([
    ["env interpolation anywhere", `services:\n  a:\n    image: ${ref}\n    ports: ["\${PORT}:1"]\n`, /interpolation/],
    ["a build section", `services:\n  a:\n    image: ${ref}\n    build: .\n`, /build/],
    ["two images", `services:\n  a:\n    image: ${ref}\n  b:\n    image: ${ref}\n`, /exactly one image/],
    ["a tag", `services:\n  a:\n    image: x:latest\n`, /not pinned/],
  ])("assertMeasuredCompose rejects %s", (_n, text, re) => {
    expect(() => assertMeasuredCompose(text)).toThrow(re);
  });
});

describe("joinUrl (nit)", () => {
  it.each([
    ["http://127.0.0.1:8787", "/attestation", "http://127.0.0.1:8787/attestation"],
    ["http://h/enclave/", "/attestation", "http://h/enclave/attestation"],
    ["https://h/a/b", "quote", "https://h/a/b/quote"],
    ["http://h/x?q=1#f", "/root", "http://h/x/root"],
  ])("%s + %s", (base, route, want) => {
    expect(joinUrl(base, route)).toBe(want);
  });
  it("rejects non-http URLs", () => {
    expect(() => joinUrl("file:///etc", "/x")).toThrow(/unsupported/);
  });
});

describe("qe-client keeps the base path (nit)", () => {
  it("posts to <base>/quote", async () => {
    const urls: string[] = [];
    const fake = (async (u: string | URL | Request) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ quote_hex: "00" }), { status: 200 });
    }) as typeof fetch;
    await httpQuoteSigner("http://127.0.0.1:8091/dev-qe/", fake).sign(new Uint8Array(1));
    expect(urls).toEqual(["http://127.0.0.1:8091/dev-qe/quote"]);
  });
});
