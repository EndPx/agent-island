# Agent Island spectator

The viewer is a read-only spectator surface and requires no wallet or avatar. Local Anvil uses the loopback development proxy. The separate Ethereum Sepolia profile and single-origin HTTPS configuration are in the [owner handoff](../../deployment/SEPOLIA_VIEWER_HANDOFF.md).

## Start the viewer

1. Run `npm ci` from the repository root using Node.js 24.18.0. Build the application ABIs with Forge if this is a fresh checkout.
2. Start local Anvil and the API using the [backend handoff](../../deployment/BACKEND_HANDOFF.md). The API default is `http://127.0.0.1:3000`. Set `SPECTATOR_API_URL` in the viewer process if the API listens on a different local port.
3. Run `npm run web` from the root and open [http://127.0.0.1:5173](http://127.0.0.1:5173). For a production-build smoke test run `npm run build:web` and `npm run preview:web`.

The Prize Desk shows a declared winner from the grading report, a pending payout from a mined local receipt, and a confirmed payout from the indexer. Ranked entries and the winner link to the canonical registered revision. Anvil receipt links open the corresponding indexed JSON evidence.

The viewer starts in a waiting, connected, or offline state based on the API response. It can retain the last indexed snapshot with a stale label after an interruption. The Bounty Board opens routes under `/bounties/<escrow>`. The Radio resumes using the returned feed cursor. Identity disclosures preserve the registered wallet and show the current resolution separately. Local identity fixtures are labeled.

## Live browser test

Start the governed Anvil instance from the backend handoff. Configure `ANVIL_GOVERNANCE_RPC_URL` if using a non-default port. The verified G01 package files and G02 runtime remain required local inputs.

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path (Get-Location).Path '.local/playwright'
npx --no-install playwright install chromium --only-shell
npm run check
npm run test:spectator
```

The test serves the built viewer against the real API while the local integration run opens both escrows, registers entries and settles prizes. It starts clean desktop and mobile browser contexts, tests cursor polling and receipt transitions, captures A paid while B is still open and its later revision is visible, then verifies the final results for B. It checks refresh, cached stale behavior, reconnection, and an unavailable first load. Screenshots are saved in `.agent-island-data/spectator/`.

Run `npm run test:sepolia-viewer` for the Sepolia-shaped browser fixture. Its results are PASS_LOCAL and use a loopback fixture API.

The landing is at `/`, Main Island is at `/island`, and the existing bounty links are under `/bounties/<escrow>`. See the [starfruit and Vercel handoff](../../deployment/STARFRUIT_VERCEL_HANDOFF.md) for the private API, public ingress, and production smoke test.
