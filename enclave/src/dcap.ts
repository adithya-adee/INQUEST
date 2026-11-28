// Quote → attestation key → QE report → PCK chain → trusted root.
//
// The same structural checks apply to a hardware quote (PCK chain to Intel's
// SGX root) and to a local dev quote (chain to the INQUEST local dev root).
// Which one passes depends only on the roots the verifier is configured with.
// QE identity is checked as MRSIGNER + ISVPRODID against an allow-list.
// Not covered here: TCB status / TCB info, CRLs, and QE ISVSVN / TCB levels;
// production verification adds those (Phala trust center, dcap-qvl).
import { createHash, verify, X509Certificate } from "node:crypto";
import { KU_DIGITAL_SIGNATURE, KU_KEY_CERT_SIGN, certConstraints } from "./der.js";
import {
  QE_ATTRIBUTES_OFFSET,
  QE_ISVPRODID_OFFSET,
  QE_MRSIGNER_OFFSET,
  QE_REPORT_DATA_OFFSET,
  parseQeCertData,
  quoteSignatureValid,
  type QeCertData,
  type TdxQuote,
} from "./quote.js";

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface TrustRoot {
  name: string;
  /** "sha256:<hex of DER>" */
  fingerprint: string;
  cert: X509Certificate;
}

/** Expected Quoting Enclave identity (QE report MRSIGNER + ISVPRODID). */
export interface QeIdentity {
  name: string;
  mrsigner: string; // 32-byte lowercase hex
  isvprodid: number;
}

/** The INQUEST local dev Quoting Service (src/dev-qe/sign.ts). */
export const DEV_QE_IDENTITY: QeIdentity = {
  name: "INQUEST local dev QE",
  mrsigner: createHash("sha256").update("inquest:dev-qe:signer:v1").digest("hex"),
  isvprodid: 2,
};

/**
 * Intel's TDX Quoting Enclave: MRSIGNER and ISVPRODID from Intel's TDX QE
 * identity (PCS /tdx/certification/v4/qe/identity, "TD_QE"); the same values
 * are in the QE report of the Intel quote the dstack simulator replays.
 */
export const INTEL_TDX_QE_IDENTITY: QeIdentity = {
  name: "Intel TDX QE",
  mrsigner: "dc9e2a7c6f948f17474e34a7fc43ed030f7c1563f1babddf6340c82e0e54a8c5",
  isvprodid: 2,
};

export const DEFAULT_QE_IDENTITIES: readonly QeIdentity[] = [DEV_QE_IDENTITY, INTEL_TDX_QE_IDENTITY];

/** "dev", "intel", or "<mrsigner hex>:<isvprodid>", comma separated. */
export function parseQeIdentities(spec: string): QeIdentity[] {
  return spec
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      if (x === "dev") return DEV_QE_IDENTITY;
      if (x === "intel") return INTEL_TDX_QE_IDENTITY;
      const m = /^([0-9a-f]{64}):(\d{1,5})$/.exec(x);
      if (!m || Number(m[2]) > 0xffff) throw new Error(`bad QE identity ${JSON.stringify(x)} (want dev, intel or <mrsigner hex>:<isvprodid>)`);
      return { name: `custom QE ${m[1]!.slice(0, 8)}…`, mrsigner: m[1]!, isvprodid: Number(m[2]) };
    });
}

export function fingerprintOf(cert: X509Certificate): string {
  return `sha256:${createHash("sha256").update(cert.raw).digest("hex")}`;
}

function commonName(cert: X509Certificate): string {
  const m = /(?:^|\n)CN=([^\n]+)/.exec(cert.subject);
  return m?.[1] ?? cert.subject.replace(/\n/g, ", ");
}

export function splitPem(pem: string): X509Certificate[] {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  return blocks.map((b) => new X509Certificate(b));
}

/** Trust roots from PEM text (one or more certificates); each must be a self-signed CA. */
export function loadTrustRoots(pem: string): TrustRoot[] {
  const certs = splitPem(pem);
  if (certs.length === 0) throw new Error("no certificates in trust root PEM");
  return certs.map((cert) => {
    if (!cert.ca || !cert.checkIssued(cert) || !cert.verify(cert.publicKey)) {
      throw new Error(`trust root ${commonName(cert)} is not a self-signed CA certificate`);
    }
    return { name: commonName(cert), fingerprint: fingerprintOf(cert), cert };
  });
}

function p1363(data: Uint8Array, cert: X509Certificate, sig: Uint8Array): boolean {
  try {
    return verify("sha256", data, { key: cert.publicKey, dsaEncoding: "ieee-p1363" }, sig);
  } catch {
    return false;
  }
}

function validAt(cert: X509Certificate, now: Date): boolean {
  return Date.parse(cert.validFrom) <= now.getTime() && now.getTime() <= Date.parse(cert.validTo);
}

/** Fingerprint of the last certificate in the quote's PCK chain, or null if it has none. */
export function chainRootFingerprint(q: TdxQuote): string | null {
  try {
    const chain = splitPem(parseQeCertData(q).pckChainPem);
    const root = chain[chain.length - 1];
    return root ? fingerprintOf(root) : null;
  } catch {
    return null;
  }
}

export interface ChainResult {
  checks: Check[];
  trustRoot?: TrustRoot;
}

/** Leaf: not a CA, digitalSignature. Issuers: CA, keyCertSign if keyUsage present, pathLen respected. */
export function chainRolesProblem(chain: readonly X509Certificate[]): string | null {
  for (let i = 0; i < chain.length; i++) {
    const c = certConstraints(chain[i]!);
    const n = commonName(chain[i]!);
    if (i === 0) {
      if (c.ca) return `leaf ${n} is a CA`;
      if (!c.keyUsage?.has(KU_DIGITAL_SIGNATURE)) return `leaf ${n} lacks digitalSignature keyUsage`;
      continue;
    }
    if (!c.hasBasicConstraints || !c.ca) return `issuer ${n} lacks basicConstraints CA:TRUE`;
    if (c.keyUsage && !c.keyUsage.has(KU_KEY_CERT_SIGN)) return `issuer ${n} lacks keyCertSign keyUsage`;
    // intermediates below this issuer (excluding the leaf)
    if (c.pathLen !== undefined && i - 1 > c.pathLen) return `issuer ${n} pathLen ${c.pathLen} < ${i - 1}`;
  }
  return null;
}

export function verifyQuoteChain(
  q: TdxQuote,
  roots: readonly TrustRoot[],
  now: Date = new Date(),
  qeIdentities: readonly QeIdentity[] = DEFAULT_QE_IDENTITIES,
): ChainResult {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail?: string) => {
    checks.push(detail === undefined ? { name, ok } : { name, ok, detail });
    return ok;
  };

  let cd: QeCertData;
  try {
    cd = parseQeCertData(q);
    add("certification data: QE report + PCK chain (DCAP v4 types 6/5)", true);
  } catch (e) {
    add("certification data: QE report + PCK chain (DCAP v4 types 6/5)", false, (e as Error).message);
    return { checks };
  }

  let chain: X509Certificate[];
  try {
    chain = splitPem(cd.pckChainPem);
  } catch (e) {
    add("PCK chain parses", false, (e as Error).message);
    return { checks };
  }
  if (chain.length < 2) {
    add("PCK chain parses", false, `need leaf + root, got ${chain.length} certificate(s)`);
    return { checks };
  }
  add("PCK chain parses", true, `${chain.length} certificates`);

  const top = chain[chain.length - 1]!;
  const trustRoot = roots.find((r) => r.fingerprint === fingerprintOf(top));
  add(
    "chain ends at a trusted root",
    trustRoot !== undefined,
    trustRoot ? trustRoot.name : `untrusted root ${commonName(top)} (${fingerprintOf(top)})`,
  );

  let linksOk = top.checkIssued(top) && top.verify(top.publicKey);
  let detail = linksOk ? "" : "root is not self-signed";
  for (let i = 0; linksOk && i < chain.length - 1; i++) {
    const [child, parent] = [chain[i]!, chain[i + 1]!];
    if (!parent.ca) [linksOk, detail] = [false, `${commonName(parent)} is not a CA`];
    else if (!child.checkIssued(parent)) [linksOk, detail] = [false, `${commonName(child)} not issued by ${commonName(parent)}`];
    else if (!child.verify(parent.publicKey)) [linksOk, detail] = [false, `bad signature on ${commonName(child)}`];
  }
  if (linksOk) {
    const expired = chain.find((c) => !validAt(c, now));
    if (expired) [linksOk, detail] = [false, `${commonName(expired)} not valid at ${now.toISOString()}`];
  }
  add("chain signatures, issuers and validity", linksOk, linksOk ? undefined : detail);
  let roles: string | null;
  try {
    roles = chainRolesProblem(chain);
  } catch (e) {
    roles = (e as Error).message;
  }
  add("certificate roles (leaf non-CA + digitalSignature; CA + pathLen)", roles === null, roles ?? undefined);

  const leaf = chain[0]!;
  add("QE report signed by the PCK leaf key", p1363(cd.qeReport, leaf, cd.qeReportSignature));

  const bind = createHash("sha256").update(cd.attestationKey).update(cd.qeAuthData).digest();
  const rd = cd.qeReport.subarray(QE_REPORT_DATA_OFFSET, QE_REPORT_DATA_OFFSET + 64);
  add(
    "QE report binds the attestation key",
    Buffer.from(rd.subarray(0, 32)).equals(bind) && rd.subarray(32).every((b) => b === 0),
  );

  const rep = Buffer.from(cd.qeReport);
  const mrsigner = rep.subarray(QE_MRSIGNER_OFFSET, QE_MRSIGNER_OFFSET + 32).toString("hex");
  const isvprodid = rep.readUInt16LE(QE_ISVPRODID_OFFSET);
  const qe = qeIdentities.find((i) => i.mrsigner === mrsigner && i.isvprodid === isvprodid);
  add(
    "QE identity (MRSIGNER, ISVPRODID) is expected",
    qe !== undefined,
    qe ? qe.name : `unknown QE mrsigner ${mrsigner} isvprodid ${isvprodid}`,
  );
  add("QE is not a debug enclave", ((rep[QE_ATTRIBUTES_OFFSET] ?? 0) & 0x02) === 0);

  add("quote signed by the attestation key", quoteSignatureValid(q));

  return trustRoot ? { checks, trustRoot } : { checks };
}
