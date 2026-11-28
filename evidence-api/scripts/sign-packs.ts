// C08 signed-pack directives for make-packs (packs.yaml), using the committed TEST ONLY PKI in
// fixtures/trust/. Deterministic: RSA PKCS#1 v1.5 + fixed signingTime.
//   $sign:                 { <file>: <signer> }   sign <file> with fixtures/trust/{certs,test-keys}/<signer>
//   $contents_from:        { <file>: <other> }    put <other>'s CMS into <file> (wrong digest)
//   $append_after_signing: <file>                 append bytes after signing (modified after signing)
// The manifest hash is taken after these, as a forger would submit the files.
import { createPrivateKey } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { addPlaceholder, embed, prepare, signPdf, type Signer } from "../src/pdfsign.js";
import { parseTrustRoots } from "../src/pdfsig.js";

const T = new URL("../../fixtures/trust/", import.meta.url);
const SIGNING_TIME = new Date(Date.UTC(2026, 10, 1)); // 2026-11-01, before the packs' as_of

function loadSigner(name: string): Signer {
  if (!/^[a-z_]+$/.test(name)) throw new Error(`bad signer name ${name}`);
  const cert = parseTrustRoots(readFileSync(new URL(`certs/${name}.pem`, T), "utf8")).roots[0];
  if (!cert) throw new Error(`no certificate for signer ${name}`);
  return { key: createPrivateKey(readFileSync(new URL(`test-keys/${name}.key.pem`, T), "utf8")), certs: [cert.der] };
}

/** True when the TEST signing keys are present locally (they are gitignored, never committed). */
export function testKeysAvailable(): boolean {
  return ["land_registry", "valuer", "insurer", "untrusted_valuer"].every((n) => existsSync(new URL(`test-keys/${n}.key.pem`, T)));
}

export type PackSigner = (name: string, bytes: Uint8Array) => Promise<Uint8Array>;

export function packSigner(overrides: Record<string, unknown>): PackSigner {
  const sign = (overrides.$sign ?? {}) as Record<string, string>;
  const contentsFrom = (overrides.$contents_from ?? {}) as Record<string, string>;
  const append = overrides.$append_after_signing as string | undefined;
  const cms = new Map<string, Buffer>();
  return async (name, bytes) => {
    const who = sign[name];
    if (!who) return bytes;
    let out: Buffer;
    const other = contentsFrom[name];
    if (other) {
      const borrowed = cms.get(other);
      if (!borrowed) throw new Error(`$contents_from: ${other} must be signed before ${name}`);
      out = embed(prepare(await addPlaceholder(bytes)), borrowed);
    } else {
      const r = await signPdf(bytes, loadSigner(who), { signingTime: SIGNING_TIME });
      cms.set(name, r.cms);
      out = r.bytes;
    }
    if (append === name) out = Buffer.concat([out, Buffer.from("\n% edited after signing (INQUEST test fixture)\n")]);
    return out;
  };
}

