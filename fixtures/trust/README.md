# Synthetic test PKI for C08 (TEST ONLY)

Everything in this directory is **public, synthetic test material** for check C08
(PDF signature verification). None of it protects anything real.

| Path | What |
|---|---|
| `roots.pem` | Default trust list (`INQUEST_TRUST_ROOTS` unset): the synthetic test root |
| `certs/*.pem` | Issuer certificates: Synthetic Land Registry, Synthetic Valuer, Synthetic Insurer, plus an untrusted root and valuer for the `signed_untrusted` pack |
| `test-keys/*.key.pem` | Issuer **private keys**, committed on purpose so `make-packs` can re-sign the fixture PDFs deterministically in CI |

- Generated once by `evidence-api/scripts/make-test-pki.ts`; CI never regenerates them.
- `.gitignore` excludes `*.pem` and `*.key` repo-wide; only this directory is excepted.
- `.gitleaks.toml` allowlists only `fixtures/trust/test-keys/*.key.pem`.
- **Never** use these keys or roots outside tests. A production trust list holds the real issuers' CAs
  (land registries, licensed valuers, insurers), configured with `INQUEST_TRUST_ROOTS`.
