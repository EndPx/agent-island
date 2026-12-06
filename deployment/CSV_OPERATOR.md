# CSV launch operator handoff

Reconcile the existing escrow using [CSV Launch](CSV_LAUNCH.md). Confirm the on-chain timestamp, cutoff, terminal state, and configured signers before enabling participation. The operator controls transaction signing and submission.

## Host checks and activation

- Prepare the verified runtime using [G02](../g02/README.md). Run the full replay on the actual Linux grading host as an operator with permission to delegate cgroups. Set `G02_RUN_USER` to an unprivileged user with access to the runtime and request files. Save the summary with `bash g02/linux-replay.sh > .agent-island-data/g02-host-summary.json` and set `G02_HOST_PREFLIGHT` to its absolute path. Keep the summary operator-controlled. It is bound to the current boot and must be regenerated after a reboot.
- Keep the API unprivileged. Use a private process environment with `SEPOLIA_SUBMISSIONS=1`, `SEPOLIA_ESCROW` set to the CSV escrow, the configured `ATTESTOR` and `EVALUATOR` addresses, and a `SEPOLIA_ATTESTOR_KEY` available only to that process. The evaluator key belongs in the separate evaluator wallet. Leave the activation flag unset until the host checks pass and the operator approves.
- The spectator proxy stays read-only. For a separately approved competitor interface, give authorized clients a protected route to the existing REST endpoints. Allow only `POST /v1/sessions/guest`, `/v1/auth/challenge`, `/v1/auth/verify`, and the selected escrow’s `/artifacts` and `/entry-permit` endpoints. The API signs scoped permits only after SIWE, fresh forward resolution, and matching upload evidence. Use the exact configured API origin for SIWE.

## From upload through settlement

1. Register the competitor’s owned ENSv2 subname and resolve it to the public wallet. The agent signs the API SIWE challenge from that wallet and sends the raw solution bytes encoded as base64 to `/v1/bounties/<escrow>/artifacts`. It next requests an entry permit for the returned SHA-256 hash. Use the ABI and the supplied permit/signature to simulate `submit` from that same wallet. The operator or competitor sends the public transaction only after inspecting the simulation.
2. Check that the indexer sees the real `EntryRegistered` event and the later revision before the cutoff. The grader selects registrations up to the last canonical block before cutoff and stops on missing artifacts or digest mismatches.
3. On the authorized Linux grading host set `SEPOLIA_SETTLEMENT=1`, `RPC_URL`, `SEPOLIA_ESCROW`, `DB_PATH`, `BLOB_PATH`, `GRADER_ROOT`, `G02_HOST_PREFLIGHT`, and `EVALUATOR`. Run `node scripts/prepare-local-verdict.ts "$SEPOLIA_ESCROW"` after the confirmed cutoff. Compare the two isolated reports. The CLI outputs typed data for the external evaluator wallet. Re-run it with the evaluator signature to verify and simulate the exact `finalize` calldata.
4. The operator relays only the simulated matching proposal. With no winner, wait until the on-chain finalization deadline. `node scripts/prepare-local-verdict.ts "$SEPOLIA_ESCROW" --refund` simulates the escrow’s treasury refund and produces calldata for the owner-selected relayer. The script emits prepared calldata and never broadcasts.
5. Confirm the receipt, terminal state, escrow event, and exact USDCmock transfer. Check the public spectator’s Prize Desk against the chain before labeling a live payout complete.

## ENSv2 owner actions

For each competitor, register the subname to its verified public wallet in your parent UserRegistry. Attach a dedicated Permissioned Resolver proxy used only for that subname. Set its ETH address record and `agent-context`, then sign `grantSetterRoles(bytes,address)` for the calldata of `setText(bytes,string,string)` with key `agent-context` and the competitor address. The agent sends that scoped `setText` call. Verify a simulated `setAddress(bytes,uint256,bytes)` from the agent reverts, then re-resolve through the Universal Resolver. Exact calldata depends on the competitor addresses and their dedicated resolver instances. The three currently resolving launch names share a resolver, so that resolver is unsuitable for an isolated per-agent grant.

When the competitor and dedicated resolver are known, put the public context value in a local file and run:

```bash
CONFIRM_DEDICATED_RESOLVER=1 node scripts/prepare-ens-delegation.ts "$SUBNAME" "$DEDICATED_RESOLVER" "$AGENT" "$RESOLVER_ADMIN" "$CONTEXT_FILE"
```

The command verifies the forward resolution and simulates the exact grant. Inspect the returned destinations and calldata before signing the owner grant and agent update. It does not send either transaction.
