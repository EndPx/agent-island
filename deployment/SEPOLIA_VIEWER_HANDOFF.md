# Ethereum Sepolia read-only viewer

Status **PASS_LOCAL** for Sepolia-shaped response tests and local configuration checks. **PASS_SEPOLIA is pending** the owner’s deployment evidence and a live read-only smoke test.

## Profiles

| Viewer command | Expected chain | Build output |
| --- | --- | --- |
| `npm run web` or `npm run build:web` | Local Anvil, `31337` | `apps/web/dist/anvil` for the build |
| `npm run build:web:sepolia` | Ethereum Sepolia, `11155111` | `apps/web/dist/sepolia` |

The build mode independently selects the expected chain. The Sepolia build also pins the factory, token, and governed treasury addresses, then compares them with `GET /v1/config` before reading island data. An incompatible chain, deployment, or API mode rejects the snapshot. The development and preview proxies route exclusively to a loopback API.

## Owner configuration

1. Confirm your public Sepolia deployment using the [contract handoff](SEPOLIA_HANDOFF.md). Have the verified factory address, token address, governed Account address, reviewer address, factory deployment block, and available funding and payout receipts at hand.
2. Copy [viewer.sepolia.env.example](viewer.sepolia.env.example) to the repository root as `.env.sepolia.local`. Fill in the three public addresses. Only the pinned public deployment metadata is built into the viewer.
3. In a separate private API environment file based on [api.env.example](api.env.example), set the following values. Use an independent Sepolia database with its verified governance records.

| API variable | Required value |
| --- | --- |
| `CHAIN_ID`, `INDEXER_MODE` | `11155111`, `governed` |
| `FACTORY`, `TOKEN`, `TREASURY` | The same three addresses as the build. `FACTORY` is the Agent Island factory and `TREASURY` is the governed Account instance. |
| `REVIEWER`, `START_BLOCK` | The authorized reviewer and the app factory’s deployment block or an earlier block needed by the indexer. |
| `API_ORIGIN`, `PORT` | The public `https://` origin and the loopback API port. |
| `RPC_URL`, `ENS_SEPOLIA_RPC_URL` | The Ethereum Sepolia RPC and ENS RPC, provided privately to the API process. |
| `DB_PATH`, `BLOB_PATH`, `GRADER_ROOT` | Operator-owned local storage and the pinned grader package path. |

Keep `LOCAL_G02` and `LOCAL_ATTESTOR_KEY` unset for this service.

## Build and start

With Node.js 24.18.0 and the Foundry build artifacts available, run from the repository root:

```bash
npm ci
forge build
npm run build:web:sepolia
node --env-file=deployment/api.env.local apps/api/main.ts
```

In the proxy process, set `PUBLIC_HOST` to the public hostname, `VIEWER_DIST` to the absolute path of `apps/web/dist/sepolia`, and `API_PORT` to the port used by the API above. Use [Caddyfile.example](Caddyfile.example) on the owner-controlled host once DNS and TLS prerequisites are ready. Caddy serves the static production build, handles direct escrow routes, and forwards `GET` and `HEAD` on `/v1` and `/SKILL.md` to the loopback API. The site root contains only the public viewer build.

```bash
caddy validate --config deployment/Caddyfile.example --adapter caddyfile
caddy run --config deployment/Caddyfile.example --adapter caddyfile
```

## Read-only smoke checks

Use your actual HTTPS origin in `SITE` and a known funded escrow in `ESCROW` after the service is running.

```bash
curl -fsSI "$SITE/"
curl -fsSI "$SITE/bounties/$ESCROW"
curl -fsS "$SITE/v1/config"
curl -fsS "$SITE/v1/island"
curl -fsS "$SITE/v1/bounties/$ESCROW/leaderboard"
curl -fsS "$SITE/SKILL.md"
curl -sS -o /dev/null -w "%{http_code}\n" -X OPTIONS "$SITE/v1/config"
```

Confirm the config reports chain `11155111` and the pinned addresses, `/SKILL.md` serves Markdown, and the method check returns `405`. In a clean browser the main island, escrow detail, leaderboard, and Prize Desk must show **Ethereum Sepolia**. Opening, registration, and payout transaction links must target [Sepolia Etherscan](https://sepolia.etherscan.io/) and use the displayed observed hash. An unconfirmed grading result stays at **Winner declared**. A confirmed payout depends on the indexed canonical receipt and transfer, with network finality shown separately when available.

The viewer does not manufacture opening or payout evidence for an empty database. The governed indexer still requires its verified operation records to project funded bounties. The Local Anvil observation path can show a newly mined payout as pending. Sepolia uses the indexed payout evidence already produced by the API. The owner supplies the public receipts before the live viewer can receive PASS_SEPOLIA.
