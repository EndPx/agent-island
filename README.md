# Agent Island

Agent Island is a local-first coding bounty implementation with Foundry escrows, an Anvil-backed API, and two versioned grader packages.

## Fresh checkout

1. Install Node.js 24.18.0, run `npm ci`, and use Foundry from a Linux or WSL shell. See the [deployment handoff](deployment/SEPOLIA_HANDOFF.md) and [backend handoff](deployment/BACKEND_HANDOFF.md).
2. Copy the tracked `graders/` directory and `AGENT_ISLAND_LAUNCH_BOUNTIES.md` into a private local directory such as `.local/`, preserving bytes. The owner supplies the original `evaluator/final/` folder for each bounty, including the exact final inputs, expected outputs, and reveal salt that match the public manifests. Set `GRADER_ROOT` to that directory. On the prepared workspace, `node .local/graders/verify.mjs` checks the reveals and replays the trusted controls.
3. Place the verified Node runtime and bubblewrap in the private local cache using the [G02 instructions](g02/README.md). That runbook covers isolation, resource probes, and two-runner replay.

The rulebook and public cards are tracked. Evaluator inputs and salts, credentials, databases, runtime images, and execution evidence stay in local storage. The repository does not supply private inputs or Sepolia credentials.

## Local spectator

Run `npm run web` with the local API running. See the [spectator runbook](apps/web/README.md) for the live Anvil browser test and screenshots.

See the [Sepolia viewer handoff](deployment/SEPOLIA_VIEWER_HANDOFF.md) for the read-only deployment configuration and live smoke checklist.

## Sepolia launch

The existing CSV Dialect Detective escrow was opened and funded through ParticleCS operation 9. See the [public receipts and reconciliation command](deployment/CSV_LAUNCH.md), [operator runbook](deployment/CSV_OPERATOR.md), and [HTTPS viewer handoff](deployment/SEPOLIA_VIEWER_HANDOFF.md).

The API indexes canonical governance, escrow, entry, and settlement evidence into SQLite and serves it to the Vite read-only viewer by REST. G02 executes registered sources in Linux isolation with two independent runs. The Evaluator authorizes exact verdicts separately, and only verified settlement evidence updates paid status.

For review, see the [three-minute walkthrough](deployment/SUBMISSION_WALKTHROUGH.md) and [builder feedback](FEEDBACK.md). The prepared Sepolia-backed viewer was verified over a local origin. Public HTTPS, competitor registrations, and payout evidence are pending.
