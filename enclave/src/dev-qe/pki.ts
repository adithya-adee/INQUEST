// Local dev PKI for the quoting service, shaped like Intel's DCAP chain:
//   INQUEST local dev root (self-signed CA)
//     └─ INQUEST local dev PCK CA (intermediate CA)
//          └─ INQUEST local dev PCK (leaf; signs QE reports)
//   + an attestation key (signs quotes), certified by the QE report.
// All P-256. Generated once and kept in a gitignored directory so the root
// fingerprint stays stable across restarts; tests build it in memory.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPrivateKey, generateKeyPairSync, X509Certificate, type KeyObject } from "node:crypto";
import { issueCert, toPem, type CertName } from "./x509.js";

export const DEV_ROOT_NAME: CertName = { cn: "INQUEST local dev root", o: "INQUEST (development only)" };
export const PCK_CA_NAME: CertName = { cn: "INQUEST local dev PCK CA", o: "INQUEST (development only)" };
export const PCK_NAME: CertName = { cn: "INQUEST local dev PCK", o: "INQUEST (development only)" };

export interface Issued {
  cert: X509Certificate;
  key: KeyObject;
}

export interface DevPki {
  root: Issued;
  pckCa: Issued;
  pck: Issued;
  attestationKey: KeyObject;
}

const p256 = () => generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;

export function generateDevPki(now: Date = new Date(), years = 10): DevPki {
  const notBefore = new Date(now.getTime() - 60_000);
  const notAfter = new Date(now.getTime() + years * 365 * 86_400_000);
  const rootKey = p256();
  const caKey = p256();
  const pckKey = p256();
  const root = issueCert({ subject: DEV_ROOT_NAME, subjectKey: rootKey, issuer: DEV_ROOT_NAME, issuerKey: rootKey, ca: true, notBefore, notAfter });
  const ca = issueCert({ subject: PCK_CA_NAME, subjectKey: caKey, issuer: DEV_ROOT_NAME, issuerKey: rootKey, ca: true, pathLen: 0, notBefore, notAfter });
  const pck = issueCert({ subject: PCK_NAME, subjectKey: pckKey, issuer: PCK_CA_NAME, issuerKey: caKey, ca: false, notBefore, notAfter });
  return {
    root: { cert: new X509Certificate(root), key: rootKey },
    pckCa: { cert: new X509Certificate(ca), key: caKey },
    pck: { cert: new X509Certificate(pck), key: pckKey },
    attestationKey: p256(),
  };
}

/** PEM chain as carried in the quote: leaf, intermediate, root. */
export function chainPem(pki: DevPki): string {
  return [pki.pck, pki.pckCa, pki.root].map((i) => toPem(i.cert.raw)).join("");
}

const FILES = {
  root: ["root.cert.pem", "root.priv.pem"],
  pckCa: ["pck-ca.cert.pem", "pck-ca.priv.pem"],
  pck: ["pck.cert.pem", "pck.priv.pem"],
  attestationKey: "attestation.priv.pem",
} as const;

export const ROOT_CERT_FILE = FILES.root[0];

/** Every file of a complete dev PKI directory, in load order. */
export const DEV_PKI_FILES = [...FILES.root, ...FILES.pckCa, ...FILES.pck, FILES.attestationKey] as const;

export class DevPkiError extends Error {}

/**
 * Load an existing dev PKI through `read(fileName)` (fileName from DEV_PKI_FILES). Never generates.
 * Checks that the chain is the one dev-qe would have written: root self-signed, PCK CA under the root,
 * PCK under the PCK CA, each key matching its certificate. Messages never quote key bytes.
 */
export function readDevPki(read: (file: string) => Buffer): DevPki {
  const load = (file: string, what: "cert" | "key") => {
    let raw: Buffer;
    try {
      raw = read(file);
    } catch (e) {
      const code = (e as { code?: string }).code;
      throw new DevPkiError(`cannot read ${file}${code ? ` (${code})` : ""}`);
    }
    try {
      return what === "cert" ? new X509Certificate(raw) : createPrivateKey(raw);
    } catch {
      throw new DevPkiError(`${file} is not a PEM ${what === "cert" ? "certificate" : "private key"}`);
    }
  };
  const issued = ([cert, key]: readonly [string, string]): Issued => {
    const c = load(cert, "cert") as X509Certificate;
    const k = load(key, "key") as KeyObject;
    if (!c.checkPrivateKey(k)) throw new DevPkiError(`${key} does not match ${cert}`);
    return { cert: c, key: k };
  };
  const pki: DevPki = {
    root: issued(FILES.root),
    pckCa: issued(FILES.pckCa),
    pck: issued(FILES.pck),
    attestationKey: load(FILES.attestationKey, "key") as KeyObject,
  };
  if (!pki.root.cert.verify(pki.root.cert.publicKey)) throw new DevPkiError(`${FILES.root[0]} is not self-signed`);
  if (!pki.pckCa.cert.verify(pki.root.cert.publicKey)) throw new DevPkiError(`${FILES.pckCa[0]} is not issued by ${FILES.root[0]}`);
  if (!pki.pck.cert.verify(pki.pckCa.cert.publicKey)) throw new DevPkiError(`${FILES.pck[0]} is not issued by ${FILES.pckCa[0]}`);
  return pki;
}

/** Load the dev PKI from `dir`, generating it on first use (private keys mode 0600). */
export function loadOrCreateDevPki(dir: string): { pki: DevPki; created: boolean } {
  if (existsSync(join(dir, FILES.attestationKey))) {
    return { created: false, pki: readDevPki((f) => readFileSync(join(dir, f))) };
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const pki = generateDevPki();
  const write = (i: Issued, [cert, key]: readonly [string, string]) => {
    writeFileSync(join(dir, cert), toPem(i.cert.raw));
    writeFileSync(join(dir, key), i.key.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  };
  write(pki.root, FILES.root);
  write(pki.pckCa, FILES.pckCa);
  write(pki.pck, FILES.pck);
  // Written last: its presence marks a complete PKI.
  writeFileSync(join(dir, FILES.attestationKey), pki.attestationKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  return { pki, created: true };
}
