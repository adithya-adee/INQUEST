# Synthetic test PKI for C08 (TEST ONLY)

Everything committed here is **public, synthetic test material** for check C08
(PDF signature verification). None of it protects anything real.

| Path | What |
|---|---|
| `roots.pem` | The trust list (the only one the pipeline loads; no env override): the synthetic test root |
| `certs/*.pem` | Issuer certificates: Synthetic Land Registry, Synthetic Valuer, Synthetic Insurer, plus an untrusted root and valuer for the `signed_untrusted` pack |
| `test-keys/*.key.pem` | Issuer signing keys: **gitignored, never committed**. Present only on the machine that built the signed packs |

- Generated once by `evidence-api/scripts/make-test-pki.ts`.
- The four `signed_*` packs are committed as built. Without the keys, `make-packs` keeps them unchanged;
  to rebuild them, regenerate the PKI (`make-test-pki`) and re-run `make-packs` (certs and packs both change).
- `.gitignore` excludes `*.pem` and `*.key` repo-wide; only `roots.pem` and `certs/*.pem` are excepted.
- **Never** use these keys or roots outside tests. A production trust list holds the real issuers' CAs
  (land registries, licensed valuers, insurers, graders, vault custodians), committed as `roots.pem`.
