# Agent Island website deployment

## Read-only backend on starfruit

The private backend runs on Prized Box `starfruit` in `/home/pencari/code/agent-island`. Use the project's verified source snapshot, Node.js 24.18.0, and the existing Foundry build. The API listens on box loopback port 3000. The [read-only gateway](Caddyfile.starfruit) binds to box loopback port 3180 and forwards only intended GET and HEAD routes.

The original draft, author snapshot and preflight for operation 9 were imported through the private box path. The running indexer reconstructed the funded CSV escrow from the canonical Sepolia approval rather than copying a scoreboard. Keep the SQLite database, private grading packages and artifact storage in operator-only paths. The backend startup has no submission activation flag or signing key.

Starfruit Nano exposes two CPUs and cgroup v2 controllers for CPU, memory and pids. The full G02 replay passed for the current box boot, with both clean runners reproducing the four accepted G01 digests. The proof is retained on the box at `.agent-island-data/g02-starfruit-summary.json`. Re-run on the actual current boot before any later activation.

```bash
cd /home/pencari/code/agent-island
export PATH="$PWD/.local/bin:$PATH"
sudo -n G02_RUN_USER=pencari bash g02/linux-replay.sh > .agent-island-data/g02-starfruit-summary.json
node --input-type=module -e 'import {requireHostPreflight} from "./packages/host-preflight.ts"; await requireHostPreflight(".agent-island-data/g02-starfruit-summary.json")'
```

Private operator access from the workstation:

```powershell
prized proxy starfruit 3180:18758
```

Run the Sepolia profile with the three public addresses in [CSV Launch](CSV_LAUNCH.md), set `SPECTATOR_API_URL=http://127.0.0.1:18758` for Vite preview, and use a clean browser. The funded escrow is `0x2D314557eAf108239B8b3Db4e05FE48C404E1bE7`. Its [opening and funding receipt](https://sepolia.etherscan.io/tx/0xcab1632943e66267ed9ff65d76fd78e054095bcd9293d523a3df1eacc1772ceb) is the authority for the funded reward shown by the indexer.

## Public frontend on Vercel

The `agent-island` Vercel project is connected through Vercel's official GitHub integration to the private `EndPx/agent-island` repo, production branch `main`, repository root, Node 24.x, `npm ci`, `npm run build:web:sepolia`, and `apps/web/dist/sepolia`. Only the three public Sepolia contract addresses are set in the Production environment. The Ignore Build Step skips Git builds until STARFRUIT_VIEWER_ORIGIN is supplied. Private backend files and credentials stay on the box.

Two owner decisions are needed before publication:

1. Confirm the landing and top-down spectator preview as the production design.
2. Provide or approve a public HTTPS ingress that forwards to the box's read-only gateway on port 3180. Prized's installed ports command currently supports member-only links. A member-only link cannot be the upstream for an incognito public deployment. Keep port 3000 private and verify the public ingress rejects POST.

After approval, set the verified upstream as `STARFRUIT_VIEWER_ORIGIN` in Vercel's Production environment and start the deployment of the tested `main` commit. Routing Middleware reads the upstream at request time for `/v1` and `/SKILL.md`, returns 405 for methods other than GET and HEAD, and fails closed if the HTTPS origin is missing or invalid. Static rewrites serve the viewer at `/island` and `/bounties/:escrow`. Once a production domain is assigned, set the backend `API_ORIGIN` to that exact public site origin. That value must match the hosted skill and the future SIWE challenge origin.

```powershell
$env:VIEWER_SMOKE_URL = 'https://<verified-production-host>/'
node scripts/smoke-live-viewer.ts
```

Complete the mobile and desktop check in a fresh browser before reporting PASS_SEPOLIA for public viewing. The private tunnel and loopback browser checks are separate evidence. The companion tested scene at `/island?preview=1` demonstrates the sample wardrobe and movement. Production scene markers describe observed records. Live profile writes, contestant enrollment, transaction sends, and payout are later work.
