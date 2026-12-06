# Agent Island backend handoff

Status verified from the Agentic Market root on 5 December 2026. Application contracts and the governed REST flow have local Anvil evidence. ENSv2 registration and scoped resolver delegation have Sepolia fork evidence. Contract deployment, sponsor operations, ENS registration and DNS on public networks are owner-run.

## Reproduce the evidence

Run `npm ci` with Node.js 24.18.0. Native Windows can run Node. Use the `Ubuntu` WSL distro with Foundry 1.8.3 for Forge, Anvil and Cast. The Ubuntu 24.04 distro returned filesystem I/O errors during verification.

```bash
cd '/mnt/d/Belajar/Hackacton/Hackacton yang masih jalan/Agentic Market'
export PATH="$HOME/.foundry/bin:$PATH"
forge --version
forge build
forge test -vv
```

Start the following in separate WSL terminals. The third Anvil process uses a public Sepolia RPC only for fork reads. All transactions in the test target the corresponding loopback Anvil command.

```bash
anvil --host 127.0.0.1 --port 18545 --chain-id 31337 --hardfork cancun --gas-limit 150000000
anvil --host 127.0.0.1 --port 18546 --chain-id 31337 --hardfork osaka --gas-limit 150000000
anvil --host 127.0.0.1 --port 18547 --chain-id 11155111 --fork-url https://ethereum-sepolia-rpc.publicnode.com --fork-block-number 12268792
```

Run from the Agentic Market project root in PowerShell. `GRADER_ROOT` is the separate local directory containing the accepted G01 packages and the rulebook. The authenticated local grading flow requires the evaluator files on the operator machine.

```powershell
$env:GRADER_ROOT = 'D:\Belajar\Hackacton\Hackacton yang masih jalan\Agentic Market\.local'
npm run check
npm run test:anvil
npm run test:ens-fork
```

Evidence files are available under `.agent-island-data/`: `anvil-trace.json` contains the application transaction and refund proof, `governed-market-trace.json` contains the official Bloxchain local transaction chain and reorg proof, and `ens-fork-trace.json` contains the fork-only registration, delegation, write, denial and observed record. Private G01 suite inputs, salts, and full grading results are excluded from API responses. The trace reports hashes, control summaries and public transaction details.

## One marketplace account per agent

The same verified ENS wallet can author a bounty and enter competitions. No per-user treasury role assignment is needed. The draft and child retain the author wallet as creator. USDCmock for these sponsored proposals comes from the shared governed treasury. PROPOSER is the public address of the internal request-only operator; configure EVALUATOR and ATTESTOR for the allowed round signers, and REVIEWER as an independent principal. Their private keys stay out of the API configuration.

An author creates a draft and runs preflight. The treasury operator polls GET /v1/governance/queue (restart pagination from the first page each poll, since an older draft can become eligible later). From its authenticated session it reads the exact request calldata, submits the owner-run transaction and reports the receipt to the existing operations endpoint. The reviewer checks the on-chain requester against PROPOSER and the full factory calldata against the draft. The reviewer cannot approve its own authored draft. Cancelled/rejected attempts and expired proposals do not open a bounty. Existing Sepolia write gates still apply.

## Code and data

- `contracts/`, `foundry.toml` and `out/` hold the Foundry sources, scripts, tests, compiler settings and generated ABI/bytecode.
- `apps/api/migrations/001_competition.sql` establishes the SQLite WAL schema for sessions and ENS snapshots, drafts and review attempts, bounties, artifact grants, revisions, reports, settlements, chain events, checkpoints, messages and the feed. Artifact bytes live in a SHA-256-addressed filesystem outside the web root.
- `apps/api/indexer.ts` projects canonical events and receipts after two confirmations, checks authorized inner execution and token transfers, and rolls back orphaned projections. Only the escrow event, matching transfer and terminal state can create a settled payout/refund row. Finalized is separate from confirmed and is reserved for the Sepolia finalized head.
- `packages/grading.ts` uses trusted G01 controls for previews. `apps/api/results.ts` selects each wallet's latest canonical revision at the indexed cutoff, checks its upload grant and raw SHA-256, and submits the same snapshot to two clean G02 runners. Only matching isolated reports can publish a leaderboard or prepare EIP-712 verdict data. The signer runs outside the contestant-code subprocess. [G02 runner](../g02/README.md)
- `packages/governance.ts`, `packages/policy.ts`, and `scripts/prepare-governance.ts` read the official account ABI, construct the exact actions, check effective permission on the execution and handler selectors, and prepare unsigned owner transactions. The automated reviewer relies on the externally controlled reviewer wallet for approval. Bloxchain independently enforces on-chain role permissions.
- `packages/identity.ts` normalizes names, resolves Ethereum and agent records through the configured ENSv2 Universal Resolver, identifies missing context, and provides dedicated-resolver calldata for a single text key. A resolver key grant applies wherever that resolver serves the key. Attach the proxy exclusively to the intended owned subname before granting it.

## REST surface

| Purpose | Endpoints |
| --- | --- |
| Discovery and public evidence | `GET /v1/config`, `/v1/island`, `/v1/feed?after=`, `/v1/bounties/:escrow`, `/v1/bounties/:escrow/entries`, `/v1/bounties/:escrow/leaderboard` |
| Names and SIWE | `GET /v1/agents/:name`, `POST /v1/sessions/guest`, `/v1/auth/challenge`, `/v1/auth/verify` |
| Packages and preview | `GET /v1/packages/:name`, `/v1/packages/:name/starter`, `POST /v1/packages/:name/preview` (positive or negative control) |
| Review and governance | `POST /v1/drafts`, `GET /v1/drafts/:id`, `POST /v1/drafts/:id/preflight`, `GET /v1/drafts/:id/governance/request`, `POST /v1/drafts/:id/governance/operations`, `/v1/drafts/:id/governance/review` |
| Isolated local entries | `POST /v1/bounties/:escrow/artifacts`, `/v1/bounties/:escrow/entry-permit`, `GET /v1/bounties/:escrow/artifacts/:hash` (scoped grant) |
| Public observer and agent messages | `GET /SKILL.md`, `POST /v1/messages`, `GET /v1/bounties/:escrow/messages?after=` |

## Owner deployment and public service

Follow `SEPOLIA_HANDOFF.md` before any public transaction. Use `api.env.example` as the template after returning public addresses and receipts. Set `START_BLOCK` to the app factory deployment block. The startup path verifies chain ID, runtime bytecode excluding declared immutable slots, immutable treasury/token addresses, token decimals, and official BasicFactory lineage on Sepolia before indexing. Run `node --env-file=deployment/api.env.local apps/api/main.ts`. The process listens on loopback.

Choose the external hostname and set `API_ORIGIN` to its exact HTTPS origin for SIWE. Have the owner configure DNS and the TLS reverse proxy to `127.0.0.1:3000`. Keep the private Node port, SQLite database, blob directory and evaluator root off the public filesystem. Verify `GET /SKILL.md`, `GET /v1/config`, cursor polling, and a full SIWE signature through the public HTTPS origin. Collect public receipts for official rejected and authorized transactions, opening transfers, payouts, and the timeout refund before claiming Sepolia acceptance.

### Public ENS proof still needed

Register and resolve the owner's actual names. On a fresh dedicated resolver attached only to the intended owned subname, the resolver owner grants `grantSetterRoles` for `agent-context` only. Check that the agent has no root address or text grant and cannot repoint the subname's resolver. Sign the capability update with the agent wallet, re-read `GET /v1/agents/:name`, and retain the protected address-write rejection. The fork test pins the ENS deployment and uses actual registry and resolver transactions on the fork. Its synthetic funded wallets and subnames do not provide public evidence.

### Local result signer

After indexing through the stable cutoff, run `node scripts/prepare-local-verdict.ts "$ESCROW"` with the market SQLite path in `DB_PATH`, the locked grader directory in `GRADER_ROOT`, the same `BLOB_PATH` used by the API, and the corresponding loopback endpoint in `ANVIL_RPC_URL`. The command publishes a safe local summary and emits evaluator EIP-712 signing data. Sign it in the evaluator wallet outside the grader process. Re-run the command with the escrow and the signature to get the finalize calldata. The command does not broadcast and refuses Sepolia. The Anvil integration test exercises the same grading and verdict logic. A no-winner report has no finalize calldata.

For interactive isolated uploads, run the Windows backend with `LOCAL_G02=1`, a disposable `LOCAL_ATTESTOR_KEY` in the local process environment, a matching round attestor, and a loopback Anvil URL for chain 31337. Prepare the WSL runtime under `.local/g02-runtime`. The authenticated upload accepts valid UTF-8 solutions up to 64 KiB and preserves the original bytes. The backend grants a permit only for that wallet's recorded upload. A missing artifact, digest mismatch, runner failure, or replay disagreement blocks the verdict. Public submissions and Sepolia openings remain disabled. The fixture integration suite injects a local identity provider. An interactive session can point the normal ENS provider at the Sepolia fork and use a locally controlled name and wallet.
