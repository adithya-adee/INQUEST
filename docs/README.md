# INQUEST docs

Start with the [project README](../README.md). Every other document, one line each:

## Using INQUEST

| Doc | What it covers |
|---|---|
| [setup.md](setup.md) | Requirements, evidence API, web demo modes, local stack, devnet, and how to run every test |
| [web-demo.md](web-demo.md) | Runbook for recording the 3-minute video: start order, click path with what to say, reset, gotchas |
| [replay.md](replay.md) | Re-running the pipeline from the documents and `pack_secret` and comparing it with an attestation |
| [../samples/README.md](../samples/README.md) | The 21 uploadable sample packs and the result each one should give |

## Reference

| Doc | What it covers |
|---|---|
| [evidence-api.md](evidence-api.md) | Evidence API endpoints, the `inquest-report-v1` report, checks C01–C08, asset types, fixtures |
| [contract/onchain-v1.md](contract/onchain-v1.md) | On-chain contract: SAS schema and attestation layout, gate config, `require_verified` check order and errors, enclave mode |
| [contract/test-findings.md](contract/test-findings.md) | Adversarial test findings for the attestation parser and address derivation |
| [devnet-transactions.md](devnet-transactions.md) | Every devnet address and transaction, checked on chain |
| [../enclave/README.md](../enclave/README.md) | The dstack TEE enclave: pipeline inside the enclave, sealed storage, quote binding, signer |
| [../fixtures/trust/README.md](../fixtures/trust/README.md) | The synthetic TEST ONLY PKI behind the C08 signature checks |

## Running the Solana layer

| Doc | What it covers |
|---|---|
| [demo.md](demo.md) | Local stack on one machine: validator, SAS, gate, evidence API, publisher, enclave mode |
| [devnet.md](devnet.md) | Deploying and running on devnet with your own keys, including enclave mode on devnet |

## Hosting

| Doc | What it covers |
|---|---|
| [vercel.md](vercel.md) | Hosting the web app on Vercel: stateless functions, state on the enclave, environment variables |
| [render.md](render.md) | The simulated-TEE backend on Render: dstack simulator, local Quoting Service and enclave in one container |

## Design

| Doc | What it covers |
|---|---|
| [../web/DESIGN_PLAN.md](../web/DESIGN_PLAN.md) | The web demo's design plan: users, screens, copy and motion decisions |
| [../web/DESIGN_NOTES.md](../web/DESIGN_NOTES.md) | Running notes on what changed in the web demo's design and why |
| [concept/rwa_verification_concept_note_v4.pdf](concept/rwa_verification_concept_note_v4.pdf) | The original concept note behind INQUEST ([LaTeX source](concept/rwa_verification_concept_note_v4.tex)) |

## Screenshots

[images/](images/) holds the screenshots used in the README, taken by `pnpm --filter @inquest/web shoot`
against a simulated-mode quickstart: [Home](images/home.png), [Console](images/console.png),
[Tidemark, purchase allowed](images/market-allowed.png), [Tidemark, purchase blocked](images/market-blocked.png),
[Auditor](images/auditor.png), [Demo view, purchase blocked](images/demo-blocked.png).
