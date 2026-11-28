// One-off generator for the synthetic C08 test PKI in fixtures/trust/. TEST ONLY.
// Keys are random, so this is NOT run by `pnpm fixtures` or CI: its output is committed, and
// make-packs only reads it (RSA PKCS#1 v1.5 signing is deterministic). Re-running it replaces
// every key and certificate, which changes every signed pack.
//
//   fixtures/trust/roots.pem             trust list: "Synthetic Test Root CA"
//   fixtures/trust/certs/<name>.pem      issuer certificates (+ an untrusted root and its issuer)
//   fixtures/trust/test-keys/<name>.key.pem  PUBLIC TEST KEYS for the issuers (never real keys)
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { makeCert, toPem } from "../src/pdfsign.js";

const T = new URL("../../fixtures/trust/", import.meta.url);
const BANNER = "# INQUEST TEST ONLY - synthetic test PKI for check C08. Not a real CA, issuer or key.\n";
const rsa = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const from = new Date(Date.UTC(2026, 0, 1));
const rootTo = new Date(Date.UTC(2036, 0, 1));
const leafTo = new Date(Date.UTC(2030, 0, 1));

await mkdir(new URL("certs/", T), { recursive: true });
await mkdir(new URL("test-keys/", T), { recursive: true });

function root(cn: string, serial: number) {
  const k = rsa();
  return { key: k.privateKey, der: makeCert({ cn, serial, notBefore: from, notAfter: rootTo, publicKey: k.publicKey, ca: true, signingKey: k.privateKey }) };
}

async function issuer(name: string, cn: string, serial: number, ca: { key: KeyObject; der: Buffer }) {
  const k = rsa();
  const der = makeCert({ cn, serial, notBefore: from, notAfter: leafTo, publicKey: k.publicKey, ca: false, issuer: ca });
  await writeFile(new URL(`certs/${name}.pem`, T), BANNER + toPem(der));
  await writeFile(new URL(`test-keys/${name}.key.pem`, T),
    BANNER + "# Public test key: committed on purpose, signs synthetic fixtures only.\n" +
    (k.privateKey.export({ type: "pkcs8", format: "pem" }) as string));
}

const trusted = root("Synthetic Test Root CA", 1);
await writeFile(new URL("roots.pem", T), BANNER + toPem(trusted.der));
await issuer("land_registry", "Synthetic Land Registry", 101, trusted);
await issuer("valuer", "Synthetic Valuer", 102, trusted);
await issuer("insurer", "Synthetic Insurer", 103, trusted);

// A CA that is NOT in roots.pem, for the signed_untrusted pack.
const untrusted = root("Synthetic Untrusted Root CA", 2);
await writeFile(new URL("certs/untrusted_root.pem", T), BANNER + toPem(untrusted.der));
await issuer("untrusted_valuer", "Synthetic Valuer", 201, untrusted);
console.log("fixtures/trust written");
