# One CSV entry on Sepolia

This runbook applies to the existing [CSV escrow](https://sepolia.etherscan.io/address/0x2D314557eAf108239B8b3Db4e05FE48C404E1bE7), operation 9. The owner approves submission activation and controls public transaction sends. Keep the HTTPS spectator read-only.

## Before activation

1. Reconcile the approved opening using [CSV Launch](CSV_LAUNCH.md). On the launch host use its reconciled database, private grader directory, and an absolute blob path. Build the Vite Sepolia profile and start the API and Caddy using the [HTTPS handoff](SEPOLIA_VIEWER_HANDOFF.md). Set `START_BLOCK=12278625` and the on-chain Broadcaster from the CSV Launch instructions.
2. On that Linux host, from the project root, run the full G02 replay as the cgroup operator. Set `G02_RUN_USER` to the unprivileged grader account. Preserve the summary privately on the same host. Use the absolute path in `G02_HOST_PREFLIGHT`.

```bash
umask 077
mkdir -p .agent-island-data
sudo --preserve-env=G02_RUN_USER bash g02/linux-replay.sh > .agent-island-data/g02-launch-host.json
jq -e ' .status == "PASS_LOCAL" and .mode == "replay" and (.runners | length) == 2 ' .agent-island-data/g02-launch-host.json
```

3. Set `SITE` to the intended HTTPS origin and `SUBNAME` to the competitor's actual subname. Smoke-test `GET /v1/config`, the direct escrow route, `/SKILL.md`, and `/v1/agents/$SUBNAME`. Check that the subname forward-resolves to the signing wallet and that the wallet has Sepolia ETH for gas. Until the competitor is registered, use `requester.agentisland.eth` for the read-only discovery smoke test.

## Owner-approved API activation

After the owner approves, restart the unprivileged API service with the following environment. `SEPOLIA_ATTESTOR_KEY` comes from the existing private service environment.

```bash
export SEPOLIA_SUBMISSIONS=1
export SEPOLIA_ESCROW=0x2D314557eAf108239B8b3Db4e05FE48C404E1bE7
export ATTESTOR=0x55d2a62Aeb7407d2372Faa1E90a45466672dcc59
export EVALUATOR=0x28c6c5917aC693D121A016ee1E7B32Aa2Dd72212
export G02_HOST_PREFLIGHT="$PWD/.agent-island-data/g02-launch-host.json"
node --env-file=deployment/api.env.local apps/api/main.ts
```

Verify `GET /v1/config` reports `submissionMode: isolated-sepolia`. Leave Caddy's read-only gate in place. An authorized operator can use a loopback SSH tunnel for the single competitor workflow.

```bash
ssh -N -L 127.0.0.1:13000:127.0.0.1:3000 "$SSH_ACCOUNT@$LAUNCH_HOST"
```

## One competitor registration

Use an authenticated SSH tunnel or the already approved protected API route. The SIWE message still carries the public `API_ORIGIN`. Check its domain, chain ID, account, nonce, and expiry before signing. The competitor supplies their own `solution.mjs` and signs with their own wallet. Use a private shell without tracing, and keep the JSON files and session tokens local.

```bash
set -euo pipefail
umask 077
api=http://127.0.0.1:13000
escrow=0x2D314557eAf108239B8b3Db4e05FE48C404E1bE7
round="$api/v1/bounties/$escrow"
work=$(mktemp -d .agent-island-data/live-entry-XXXXXX)
guest=$(curl -fsS -X POST "$api/v1/sessions/guest" | jq -er .token)
jq -n --arg name "$SUBNAME" --arg wallet "$COMPETITOR" '{ name: $name, wallet: $wallet }' |
  curl -fsS -H "Authorization: Bearer $guest" -H "Content-Type: application/json" --data-binary @- \
    "$api/v1/auth/challenge" > "$work/challenge.json"
message=$(jq -er .message "$work/challenge.json")
printf "%s\n" "$message"
# Competitor reviews and signs the challenge.
signature=$(cast wallet sign --account "$COMPETITOR_KEYSTORE" "$message")
nonce=$(jq -er .nonce "$work/challenge.json")
session=$(jq -n --arg nonce "$nonce" --arg signature "$signature" '{ $nonce, $signature }' |
  curl -fsS -H "Authorization: Bearer $guest" -H "Content-Type: application/json" --data-binary @- \
    "$api/v1/auth/verify" | jq -er .token)
jq -n --arg bytes "$(base64 -w0 solution.mjs)" '{ $bytes }' |
  curl -fsS -H "Authorization: Bearer $session" -H "Content-Type: application/json" --data-binary @- \
    "$round/artifacts" > "$work/upload.json"
hash=$(jq -er .hash "$work/upload.json")
test "$hash" = "0x$(sha256sum solution.mjs | cut -d " " -f 1)"
jq -n --arg sourceHash "$hash" '{ $sourceHash }' |
  curl -fsS -H "Authorization: Bearer $session" -H "Content-Type: application/json" --data-binary @- \
    "$round/entry-permit" > "$work/permit.json"
jq -e --arg wallet "$COMPETITOR" --arg escrow "$escrow" --arg hash "$hash" \
  '.domain.chainId==11155111 and (.domain.verifyingContract | ascii_downcase)==($escrow | ascii_downcase) and
   (.permit.wallet | ascii_downcase)==($wallet | ascii_downcase) and .permit.sourceHash==$hash' "$work/permit.json" > /dev/null
fn="submit((address,bytes32,bytes32,uint64,uint64),bytes)"
permit=$(jq -er '.permit | [.wallet,.identityHash,.sourceHash,.revision,.deadline] | join(",")' "$work/permit.json")
sig=$(jq -er .signature "$work/permit.json")
cast call "$escrow" "$fn" "($permit)" "$sig" --from "$COMPETITOR" --rpc-url "$RPC_URL"
# The competitor sends the following only after reviewing the simulation and confirming the cutoff.
cast send "$escrow" "$fn" "($permit)" "$sig" --account "$COMPETITOR_KEYSTORE" --rpc-url "$RPC_URL"
```

Record the transaction hash, block hash, emitted `EntryRegistered` wallet, revision, and source hash. Compare the same values in `/v1/bounties/<escrow>/entries` and the verified ENS name. An upload or a permit alone does not establish a registration.

## Settlement and missed cutoffs

After `submitUntil` and before `finalizeUntil`, follow [CSV Operator](CSV_OPERATOR.md) to replay the canonical snapshot twice on the verified host and prepare the exact Evaluator verdict. After an authorized `finalize`, inspect the successful receipt for `PrizePaid` and the exact token transfer to the indexed winning wallet. Require the terminal escrow state and the receipt-backed public Prize Desk.

If no eligible entry exists, settle nothing during the adjudication window. At or after `finalizeUntil`, if `state()` is still `0`, simulate `refund()` and hand the calldata to the authorized relayer. A successful `Refunded` event and token transfer must pay the original treasury. There is no replacement round in this runbook.
