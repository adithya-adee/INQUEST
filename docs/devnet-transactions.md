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
| Publisher (authorized SAS signer; the gate refuses its attestations in enclave mode 1) | [`GYcNqEAfAi3vAopf9UgvyU6n7z1C1jgsZ8oxe18a9vDD`](https://explorer.solana.com/address/GYcNqEAfAi3vAopf9UgvyU6n7z1C1jgsZ8oxe18a9vDD?cluster=devnet) |

The gate Config currently reads: `enclave_mode` 1, `expected_signer` = the enclave signer above,
`max_tier` 3, `required_bitmap` 127 (C01–C07), `max_age_secs` 90 days. The attestation above carries the
enclave signer's key. The enclave runs in the dstack simulator on a developer machine, so its quote chains
to a local development root, not Intel ([devnet.md](devnet.md#enclave-on-devnet)).

The enclave registration was made on 2026-11-28 and expires at **2026-12-28 19:18 UTC**. After that,
`require_verified` on devnet fails with `EnclaveExpired` until the enclave is registered again
(`pnpm devnet:setup --enclave-url …`).

## Enclave-signed run (28 Nov 2026, enclave mode 1)

Asset `INQ-IN-2026-0001`, evidence pipeline and signer at commit `8e4afe6168eb8835f7bf2e52057012187c250c55`,
signed inside the enclave (local dstack simulator). The gate accepts only attestations signed by the
registered enclave key with measurement (RTMR3) `f28a1490ee924e93…`. The quote was verified against the
INQUEST local dev root (`sha256:816fe18c51044d2b1e45900e0cbdba6d3bffa7e0eee532b5a7137a594e90ca6f`), not
Intel: the local Quoting Service re-signs it, so this run proves the flow, not hardware.

| Step | Transaction |
|---|---|
| PASS attestation published (refresh, enclave) | [`3xi6PuKp…5XgCVAkW`](https://explorer.solana.com/tx/3xi6PuKptNv5ypw8Q2BmZDNV1gzgkYnYuPryBJAWiZ6gWJ2MfVsTyTP4yftVYaE6H3ZMvZsihFFuVsw65XgCVAkW?cluster=devnet) |
| `require_verified` OK + `Verified` event (caller) | [`4sveSgga…GrqrsQUE`](https://explorer.solana.com/tx/4sveSggaWviEHFmT2p1fNnMuN91EQwaEE57e563bCroGLTFLUjnKwpZgcLDr9KPcEpJnPCYW5vUesUPsGrqrsQUE?cluster=devnet) |
| Attestation revoked: SAS `CloseAttestation` (enclave) | [`4ChbuGkf…HTy3MsZ7`](https://explorer.solana.com/tx/4ChbuGkfjfwEP3SnFgKsLGWWWBe9gSSAT5Ja7XicDPAJbpDrjKaqKNU47NVjCohaztJRsAtRVxTUmzJEHTy3MsZ7?cluster=devnet) |
| `require_verified` refused: `AttestationMissing` (6000), failed tx (caller) | [`3F8CcR3X…W1TZduQh`](https://explorer.solana.com/tx/3F8CcR3Xp1hA7XmJkNie5tBwvuYYXh9Q5GvmV8gcGbJx2hYeLtANxceu4XRhs7bnPAMDSKc9ieWbYbGrW1TZduQh?cluster=devnet) |
| PASS attestation re-published (create, enclave) | [`42aywT74…wjuaxc33`](https://explorer.solana.com/tx/42aywT74hQhWHV6J1PNJBeHWqpvHNDHQvYXg6HeWshy7Lu6k1n72NZ5SBiaTU7J984z96uwta8x66H1pwjuaxc33?cluster=devnet) |
| `require_verified` OK on the live attestation (end state) | [`4iXjtzub…uGYcz56U`](https://explorer.solana.com/tx/4iXjtzubyH7rwtBqy5i6d7QVnH68LfTr89VksRYpJmNCrQ1RdYFKtqF6UswaYKkkBkDXckdxPDqFGPkpuGYcz56U?cluster=devnet) |

The refused gate call was sent with `skipPreflight` so the refusal is recorded on chain. The re-published
attestation is left live: `inquest-cli check --asset INQ-IN-2026-0001` succeeds until it expires.

## Setup

| Step | Transaction |
|---|---|
| SAS credential `inquest` created | [`2SfVCvHi…NR4H2Nt4`](https://explorer.solana.com/tx/2SfVCvHidBzCqNAmVck3mUD94txXgafZaagRbCU2YQagQoaJWGGacTrrYzZufqZ5WRQXvAJcar9gaGRyNR4H2Nt4?cluster=devnet) |
| SAS schema `inquest-asset` v1 created | [`5ggEDDUp…SrxTzCDW`](https://explorer.solana.com/tx/5ggEDDUpzd4h8wAWscf9YQSPWtaMoxZPDkhhJQN9myJWJanqng9JC2ChPmCSHBCSx6EKbi18JWf1Fr2USrxTzCDW?cluster=devnet) |
| Gate `init_config` | [`3dMoQQag…n9LhZ39J`](https://explorer.solana.com/tx/3dMoQQagKb1j5mfLsc2fWsS1FoXUrQFbR7Dnyd3X8YHUgND7rsVn5AYCfLpqCCFPkCcNZ1UzgYKRUQRgn9LhZ39J?cluster=devnet) |
| SAS authorized signers = [publisher, enclave] | [`37eKwj2V…urXVqtae`](https://explorer.solana.com/tx/37eKwj2VuquutF9FPj2ciPRZp8DQrGCcwfGdrMG5LVRevwrsJ3XqDCcfHQXAHY3NekdniAmpxgCGGXWiurXVqtae?cluster=devnet) |
| Gate enclave mode: `register_enclave` + `update_config` (expected_signer = enclave) + `set_enclave_policy(1)` | [`5AvMsavW…xwrFzPsm`](https://explorer.solana.com/tx/5AvMsavWgSVsCcpZuqcsUT4CW4dZMGABy4AqV3QhYV5ejAPH8Ldv9vit1jurvQWeYgt9vmjFnybnbWArxwrFzPsm?cluster=devnet) |

## Earlier publisher-key run (before enclave mode)

An earlier run the same day (evidence API at commit `009ad9caba68fb107e9574067e7ba0e3c336e0f6`) signed with
the publisher key, before the gate switched to enclave mode 1. Its transactions stay on chain, but the
current gate would refuse a publisher-signed attestation. Publish
[`2g5RmAoY…`](https://explorer.solana.com/tx/2g5RmAoY54HmeyM2R6kVCsKBqdHGfRuwysf4RW9n4V1SwpCFSauKLUQZPNXjxGUSSEnx8ypoY3QQxCPGaCSzpPvh?cluster=devnet),
refused gate call
[`5PEErpYe…`](https://explorer.solana.com/tx/5PEErpYenWwBzPMZGot6e91Wgy6oBaP9xcoFvwRHrBpm8y3Yr59uZ7i3Ay8Z9Le4KSQnuAWcwZLR6tcqBkg2YTnk?cluster=devnet),
end-state gate call
[`3rB5hiPe…`](https://explorer.solana.com/tx/3rB5hiPeR1Byascu6tP1EUAWkS6sQzXrkTD3QMoEuH9BuTma6dxs4mH3Wqj1Gd6YSgvz8viwbmDsG8z7AbfttYbF?cluster=devnet).
