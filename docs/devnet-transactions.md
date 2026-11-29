# Devnet addresses and transactions

Every address and signature below was checked against devnet with read-only RPC calls on 2026-11-29.

## Addresses

| Item | Address |
|---|---|
| Gate program | [`J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG`](https://explorer.solana.com/address/J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG?cluster=devnet) |
| SAS program | [`22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG`](https://explorer.solana.com/address/22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG?cluster=devnet) |
| SAS credential `inquest` | [`5oBfn6ubLZAkU4ZaVjqBAfAD5i2nAYkryCeKC29N9SBE`](https://explorer.solana.com/address/5oBfn6ubLZAkU4ZaVjqBAfAD5i2nAYkryCeKC29N9SBE?cluster=devnet) |
| SAS schema `inquest-asset` v1 | [`8aMftTjfMiScM74FkcNBgG1CzPoUe1siCrH3wfk4SYVj`](https://explorer.solana.com/address/8aMftTjfMiScM74FkcNBgG1CzPoUe1siCrH3wfk4SYVj?cluster=devnet) |
| Gate config (PDA `["config"]`) | [`7obXKTyYUhTGk6LBSqh1ozj9bf1fX6mZoiJFXp1f5vGx`](https://explorer.solana.com/address/7obXKTyYUhTGk6LBSqh1ozj9bf1fX6mZoiJFXp1f5vGx?cluster=devnet) |
| Enclave signer (`expected_signer`, enclave mode 1) | [`AZQKmGd7HPSZc6acV7xJFnUfXJBnr1feJLUyxTzgurKq`](https://explorer.solana.com/address/AZQKmGd7HPSZc6acV7xJFnUfXJBnr1feJLUyxTzgurKq?cluster=devnet) |
| EnclaveRecord (PDA `["enclave", signer]`) | [`EXvAYQwnMQxfqDjRL9axAs8k8ZCCxLGU3QA1dy1igzc4`](https://explorer.solana.com/address/EXvAYQwnMQxfqDjRL9axAs8k8ZCCxLGU3QA1dy1igzc4?cluster=devnet) |
| Attestation for `INQ-IN-2026-0001` (PASS, enclave-signed) | [`6X29rMo9RbHA84mxZ6NbbokKSMUuxEKLQoVmJFSCopz3`](https://explorer.solana.com/address/6X29rMo9RbHA84mxZ6NbbokKSMUuxEKLQoVmJFSCopz3?cluster=devnet) |
| Admin (credential authority, config admin) | [`GPmNV1GJnfradnMxu5mUaiGW6cgKZkLKnBMHXLZRZgCH`](https://explorer.solana.com/address/GPmNV1GJnfradnMxu5mUaiGW6cgKZkLKnBMHXLZRZgCH?cluster=devnet) |
| Publisher key (signer in the first run, before enclave mode) | [`GYcNqEAfAi3vAopf9UgvyU6n7z1C1jgsZ8oxe18a9vDD`](https://explorer.solana.com/address/GYcNqEAfAi3vAopf9UgvyU6n7z1C1jgsZ8oxe18a9vDD?cluster=devnet) |

The gate Config currently reads: `enclave_mode` 1, `expected_signer` = the enclave signer above,
`max_tier` 3, `required_bitmap` 127 (C01–C07), `max_age_secs` 90 days. The attestation above carries the
enclave signer's key. The enclave runs in the dstack simulator on a developer machine, so its quote chains
to a local development root, not Intel ([devnet.md](devnet.md#enclave-on-devnet)).

The enclave registration was made on 2026-11-28 and expires at **2026-12-28 19:18 UTC**. After that,
`require_verified` on devnet fails with `EnclaveExpired` until the enclave is registered again
(`pnpm devnet:setup --enclave-url …`).

## First devnet run (28 Nov 2026, publisher mode)

Asset `INQ-IN-2026-0001`, evidence API at commit `009ad9caba68fb107e9574067e7ba0e3c336e0f6`, signed with the
publisher key. This run predates the switch to enclave mode; the transactions stay on chain as a record of
the full pass / revoke / block / re-publish loop.

| Step | Transaction |
|---|---|
| PASS attestation published (create, publisher) | [`2g5RmAoY…aCSzpPvh`](https://explorer.solana.com/tx/2g5RmAoY54HmeyM2R6kVCsKBqdHGfRuwysf4RW9n4V1SwpCFSauKLUQZPNXjxGUSSEnx8ypoY3QQxCPGaCSzpPvh?cluster=devnet) |
| `require_verified` OK + `Verified` event (caller) | [`5yp4SNj9…pzhciEq2`](https://explorer.solana.com/tx/5yp4SNj98BYcwApiZDsJVaaPcy4zpfLhNZmsLgu8JGtZw7e1cJF1XFxwHEAZtosBZ3HGPJ9RsfMBr2PapzhciEq2?cluster=devnet) |
| attestation revoked: SAS `CloseAttestation` (publisher) | [`33eWquqc…fzbXqink`](https://explorer.solana.com/tx/33eWquqcPPekepdyY89HXj7GVoZY2PbSwCqkN5r4rgJrbfY1eZ7bgU7qPgkPxzmDFFyYdWs2qQogwSfDfzbXqink?cluster=devnet) |
| `require_verified` refused: `AttestationMissing` (6000), failed tx (caller) | [`5PEErpYe…Bkg2YTnk`](https://explorer.solana.com/tx/5PEErpYenWwBzPMZGot6e91Wgy6oBaP9xcoFvwRHrBpm8y3Yr59uZ7i3Ay8Z9Le4KSQnuAWcwZLR6tcqBkg2YTnk?cluster=devnet) |
| PASS attestation re-published (create, publisher) | [`2ikmMShf…th1UGEH9`](https://explorer.solana.com/tx/2ikmMShfFFdGfLVLaiAmEbUJH2orR7X9fh4e9EaenhxEjxVDC6RVUQQXweVAzxufw8Urs797ydfoP6iKth1UGEH9?cluster=devnet) |
| `require_verified` OK on the live attestation | [`3rB5hiPe…AbfttYbF`](https://explorer.solana.com/tx/3rB5hiPeR1Byascu6tP1EUAWkS6sQzXrkTD3QMoEuH9BuTma6dxs4mH3Wqj1Gd6YSgvz8viwbmDsG8z7AbfttYbF?cluster=devnet) |

Setup:

| Step | Transaction |
|---|---|
| SAS credential `inquest` created | [`2SfVCvHi…NR4H2Nt4`](https://explorer.solana.com/tx/2SfVCvHidBzCqNAmVck3mUD94txXgafZaagRbCU2YQagQoaJWGGacTrrYzZufqZ5WRQXvAJcar9gaGRyNR4H2Nt4?cluster=devnet) |
| SAS schema `inquest-asset` v1 created | [`5ggEDDUp…SrxTzCDW`](https://explorer.solana.com/tx/5ggEDDUpzd4h8wAWscf9YQSPWtaMoxZPDkhhJQN9myJWJanqng9JC2ChPmCSHBCSx6EKbi18JWf1Fr2USrxTzCDW?cluster=devnet) |
| gate `init_config` | [`3dMoQQag…n9LhZ39J`](https://explorer.solana.com/tx/3dMoQQagKb1j5mfLsc2fWsS1FoXUrQFbR7Dnyd3X8YHUgND7rsVn5AYCfLpqCCFPkCcNZ1UzgYKRUQRgn9LhZ39J?cluster=devnet) |

The refused gate call was sent with `skipPreflight` so the refusal is recorded on chain. Later
enclave-mode transactions (enclave registration, enclave-signed publishes and gate calls) are listed on the
[attestation](https://explorer.solana.com/address/6X29rMo9RbHA84mxZ6NbbokKSMUuxEKLQoVmJFSCopz3?cluster=devnet)
and [EnclaveRecord](https://explorer.solana.com/address/EXvAYQwnMQxfqDjRL9axAs8k8ZCCxLGU3QA1dy1igzc4?cluster=devnet)
pages on Explorer.
