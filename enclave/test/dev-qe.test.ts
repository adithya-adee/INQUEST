import type { AddressInfo } from "node:net";
import { X509Certificate } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toHex } from "@inquest/publisher";
import {
  DEV_ROOT_NAME,
  OFFSETS,
  SIGNED_LEN,
  SIG_DATA_OFFSET,
  chainPem,
  createQeServer,
  fingerprintOf,
  generateDevPki,
  httpQuoteSigner,
  loadTrustRoots,
  parseQeCertData,
  parseTdxQuote,
  signQuote,
  splitPem,
  toPem,
  verifyQuoteChain,
  type DevPki,
  type TrustRoot,
} from "../src/index.js";
import { SIM_QUOTE } from "./helpers.js";

const pki = generateDevPki();
const other = generateDevPki();
const roots = (p: DevPki): TrustRoot[] => loadTrustRoots(toPem(p.root.cert.raw));
const verify = (q: Uint8Array, p: DevPki = pki, now?: Date) => verifyQuoteChain(parseTdxQuote(q), roots(p), now);
const failed = (r: ReturnType<typeof verify>) => r.checks.filter((c) => !c.ok).map((c) => c.name);

describe("dev PKI", () => {
  it("issues a root CA, an intermediate CA and a non-CA PCK leaf that chain", () => {
    expect(pki.root.cert.ca).toBe(true);
    expect(pki.root.cert.checkIssued(pki.root.cert)).toBe(true);
    expect(pki.root.cert.verify(pki.root.cert.publicKey)).toBe(true);
    expect(pki.pckCa.cert.ca).toBe(true);
    expect(pki.pckCa.cert.verify(pki.root.cert.publicKey)).toBe(true);
    expect(pki.pck.cert.ca).toBe(false);
    expect(pki.pck.cert.verify(pki.pckCa.cert.publicKey)).toBe(true);
    expect(pki.pck.cert.subject).toContain("CN=INQUEST local dev PCK");
  });

  it("PEM round-trips and the chain is leaf, intermediate, root", () => {
    const chain = splitPem(chainPem(pki));
    expect(chain.map((c) => fingerprintOf(c))).toEqual([pki.pck, pki.pckCa, pki.root].map((i) => fingerprintOf(i.cert)));
    expect(new X509Certificate(toPem(pki.root.cert.raw)).raw.equals(pki.root.cert.raw)).toBe(true);
  });

  it("loadTrustRoots names the root and refuses a non-root certificate", () => {
    const [r] = roots(pki);
    expect(r!.name).toBe(DEV_ROOT_NAME.cn);
    expect(r!.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(() => loadTrustRoots(toPem(pki.pck.cert.raw))).toThrow(/not a self-signed CA/);
    expect(() => loadTrustRoots("")).toThrow(/no certificates/);
  });
});

describe("signQuote (local Quoting Service)", () => {
  const signed = signQuote(pki, SIM_QUOTE);
  const q = parseTdxQuote(signed);

  it("keeps header and TD report body (MRTD, RTMRs, report_data) byte-identical", () => {
    expect(toHex(signed.subarray(0, SIGNED_LEN))).toBe(toHex(SIM_QUOTE.subarray(0, SIGNED_LEN)));
    expect(q.padding).toBe(0);
  });

  it("carries DCAP v4 certification data: QE report, QE report signature, auth data, PEM chain", () => {
    const cd = parseQeCertData(q);
    expect(cd.qeReport).toHaveLength(384);
    expect(cd.qeReportSignature).toHaveLength(64);
    expect(cd.qeAuthData).toHaveLength(32);
    expect(cd.pckCertType).toBe(5);
    expect(splitPem(cd.pckChainPem)).toHaveLength(3);
  });

  it("verifies end to end against the dev root", () => {
    const r = verify(signed);
    expect(failed(r)).toEqual([]);
    expect(r.trustRoot?.name).toBe("INQUEST local dev root");
    expect(r.trustRoot?.fingerprint).toBe(fingerprintOf(pki.root.cert));
  });

  it("accepts a bare 632-byte header||body and rejects non-TDX input", () => {
    expect(failed(verify(signQuote(pki, SIM_QUOTE.slice(0, SIGNED_LEN))))).toEqual([]);
    expect(() => signQuote(pki, SIM_QUOTE.slice(0, 100))).toThrow(/at least 632/);
    const sgx = SIM_QUOTE.slice();
    sgx[4] = 0;
    expect(() => signQuote(pki, sgx)).toThrow(/not a TDX quote/);
  });
});

describe("chain verification fails closed", () => {
  const signed = signQuote(pki, SIM_QUOTE);
  const flip = (o: number) => {
    const b = signed.slice();
    b[o] = (b[o] ?? 0) ^ 1;
    return b;
  };

  it("with a different trust root", () => {
    const r = verify(signed, other);
    expect(failed(r)).toEqual(["chain ends at a trusted root"]);
    expect(r.trustRoot).toBeUndefined();
  });

  it("with a tampered TD report body byte (RTMR0)", () => {
    expect(failed(verify(flip(OFFSETS.rtmr0)))).toEqual(["quote signed by the attestation key"]);
  });

  it("with tampered report_data", () => {
    expect(failed(verify(flip(OFFSETS.reportData + 5)))).toEqual(["quote signed by the attestation key"]);
  });

  it("with a tampered quote signature", () => {
    expect(failed(verify(flip(SIG_DATA_OFFSET + 10)))).toEqual(["quote signed by the attestation key"]);
  });

  it("with a swapped attestation key", () => {
    const b = signed.slice();
    const otherKey = parseQeCertData(parseTdxQuote(signQuote(other, SIM_QUOTE))).attestationKey;
    b.set(otherKey, SIG_DATA_OFFSET + 64);
    expect(failed(verify(b))).toEqual(["QE report binds the attestation key", "quote signed by the attestation key"]);
  });

  it("with a tampered QE report", () => {
    expect(failed(verify(flip(SIG_DATA_OFFSET + 136 + 70)))).toEqual(["QE report signed by the PCK leaf key"]);
  });

  it("with a broken chain (intermediate from another PKI with the same name)", () => {
    const broken = signQuote({ ...pki, pckCa: other.pckCa }, SIM_QUOTE);
    const r = verify(broken);
    expect(failed(r)).toEqual(["chain signatures, issuers and validity"]);
    expect(r.checks.find((c) => !c.ok)?.detail).toMatch(/bad signature/);
  });

  it("outside the certificates' validity", () => {
    const r = verify(signed, pki, new Date(Date.now() + 20 * 365 * 86_400_000));
    expect(failed(r)).toEqual(["chain signatures, issuers and validity"]);
  });

  it("conformance: the simulator's captured Intel quote passes every check but the patched quote signature", () => {
    // The fixture embeds a genuine Intel PCK chain + QE report. Taking its own
    // root as trusted is only a format check of the parser/verifier against real
    // DCAP data, not a trust decision.
    const q = parseTdxQuote(SIM_QUOTE);
    const chain = splitPem(parseQeCertData(q).pckChainPem);
    expect(chain[2]!.subject).toContain("CN=Intel SGX Root CA");
    const r = verifyQuoteChain(q, loadTrustRoots(chain[2]!.toString()), new Date("2026-11-28T00:00:00Z"));
    expect(r.trustRoot?.name).toBe("Intel SGX Root CA");
    expect(r.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(["quote signed by the attestation key"]);
  });

  it("for the raw simulator quote (replayed fixture, patched report_data)", () => {
    const r = verify(SIM_QUOTE);
    expect(failed(r)).toContain("chain ends at a trusted root");
    expect(failed(r)).toContain("quote signed by the attestation key");
  });
});

describe("Quoting Service HTTP", () => {
  let base: string;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const s = createQeServer(pki);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    close = () => new Promise((r) => s.close(() => r()));
  });
  afterAll(() => close());

  it("GET /root returns the root PEM and its sha256 fingerprint", async () => {
    const r = (await (await fetch(`${base}/root`)).json()) as { name: string; pem: string; fingerprint: string };
    expect(r.name).toBe("INQUEST local dev root");
    expect(r.fingerprint).toBe(fingerprintOf(pki.root.cert));
    expect(loadTrustRoots(r.pem)[0]!.fingerprint).toBe(r.fingerprint);
  });

  it("POST /quote signs a simulator quote", async () => {
    const q = await httpQuoteSigner(base).sign(SIM_QUOTE);
    expect(failed(verify(q))).toEqual([]);
  });

  it("POST /quote rejects junk", async () => {
    const r = await fetch(`${base}/quote`, { method: "POST", body: JSON.stringify({ quote_hex: "00ff" }) });
    expect(r.status).toBe(400);
    expect((await fetch(`${base}/quote`, { method: "POST", body: "{}" })).status).toBe(400);
    await expect(httpQuoteSigner(base).sign(new Uint8Array(10))).rejects.toThrow(/returned 400/);
  });
});
