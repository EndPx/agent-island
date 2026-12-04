# Agent Island deployment handoff

Checkpoint A · updated 5 December 2026 · PASS_LOCAL for the application contracts. PUBLIC TRANSACTIONS ARE OWNER-RUN.

Build from the Agentic Market project root with `npm ci` and Foundry 1.8.3 (cae51ad458f6abb64852b7709eb784352429825d). Solidity 0.8.39+commit.ce47f2c8, Cancun, via IR, optimizer 200, metadata bytecode hash none, OpenZeppelin 5.6.1. On Windows use `wsl -d Ubuntu`, then `cd '/mnt/d/Belajar/Hackacton/Hackacton yang masih jalan/Agentic Market'` and `export PATH="$HOME/.foundry/bin:$PATH"`.

| Artifact (ABI and creation/runtime bytecode in one JSON) | Build SHA-256 |
| --- | --- |
| `out/USDCmock.sol/USDCmock.json` | `0ac4de6bdb97decea16a30ac078667597cbf64a0d5c76fbd6984d939387018af` |
| `out/BountyFactory.sol/BountyFactory.json` | `5f548843510e7853fe56b958d8c237880b1764460984d4584753c9e402fee396` |
| `out/BountyEscrow.sol/BountyEscrow.json` | `06102bc262c1fc52c17dd30cf22ad306044e4112d2c55e135bad974a244953de` |

The rebuilt artifacts have identical ABIs and creation/runtime bytecode to the first handoff. The JSON file hashes above are for the rebuilt artifacts. If you already deployed the earlier build, the workspace relocation requires no contract redeployment.

## Local Anvil evidence

```bash
forge build
forge test -vv
anvil --host 127.0.0.1 --port 18545 --chain-id 31337 --hardfork cancun --gas-limit 150000000
```

In a second terminal from the workspace run `node tests/contract-trace.ts`. The trace is in `.agent-island-data/anvil-trace.json`. The application factory's authorized treasury for that trace is a local fixture. It does not supply Bloxchain role evidence. The trace uses actual transactions and exact token balances.

Observed application gas used on Anvil: token deploy 485,564, app factory deploy 1,847,690, funded child about 1,144,000 through the fixture, initial entry about 101,200, revision about 47,100, payout 69,797–86,897, refund 72,624. The Forge deployment dry run budgeted 3,033,230 gas with its multiplier. Re-estimate on Sepolia using actual actors and current fees.

## Before any owner broadcast

1. **Governed Account owner.** Confirm the current official Sepolia catalog and verify `isClone(account)` on official BasicFactory `0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8`. If you need to mint an Account, use the official BasicFactory flow with your own wallet. The catalog reports roughly 76.7 million gas for a Sepolia mint and a 100 million gas send limit. Check sender balance, RPC/chain limits, and max fee. Do not substitute the BasicFactory or BasicAccount template address for your clone.
2. **Deployer.** Set the values in `deployment/config.example.sh` privately and simulate before broadcasting. USDCmock mints the fixed initial supply directly to the governed Account. The application BountyFactory constructor receives `(USDCmock, GOVERNED_ACCOUNT)`. The minimum combined supply and total bounded allowance for A+B+C is `1500000001` atomic units.
3. **Account owner.** Configure exact target/selector whitelist pairs for token `approve(address,uint256)` and factory `createFunded((bytes32,bytes32,address,address,address,uint256,uint64,uint64))`. Grant distinct principals the required request versus approval/cancellation permissions. Use a bounded allowance. Keep meta request-and-approve and meta approval authority out of the proposer role. Admin policy changes remain privileged and must be accounted for in evidence.
4. **Proposer.** Submit the frozen operation with ETH value zero, exact factory target/selector, and an absolute submission deadline after the earliest execution time. Record the request ID and calldata digest.
5. **Reviewer.** Approve only after trusted preflight, exact on-chain operation comparison and the timelock. BasicAccount's configured timelock is 1–90 days. Direct allowance and each direct opening request can have their own wait. Budget those waits and refresh deadlines before requesting. Meta approval has separate permissions and timing. This handoff uses the direct timelock path.

Official sources: [Bloxchain catalog](https://github.com/PracticalParticle/Bloxchain-Protocol/blob/main/official-deployed-addresses.json) · [protocol and SDK](https://github.com/PracticalParticle/Bloxchain-Protocol).

### Sepolia read-only and simulation

```bash
cast chain-id --rpc-url "$SEPOLIA_RPC_URL"
cast code "$GOVERNED_ACCOUNT" --rpc-url "$SEPOLIA_RPC_URL"
cast call 0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8 'isClone(address)(bool)' "$GOVERNED_ACCOUNT" --rpc-url "$SEPOLIA_RPC_URL"
cast call "$GOVERNED_ACCOUNT" 'getTimeLockPeriodSec()(uint256)' --rpc-url "$SEPOLIA_RPC_URL"
forge script contracts/script/Deploy.s.sol:Deploy --rpc-url "$SEPOLIA_RPC_URL" --sender "$DEPLOYER" -vv
```

### Owner-only Sepolia broadcast and verification

```bash
forge script contracts/script/Deploy.s.sol:Deploy --rpc-url "$SEPOLIA_RPC_URL" --sender "$DEPLOYER" --account "$FOUNDRY_KEYSTORE" --broadcast -vv
cast call "$USDCMOCK" 'decimals()(uint8)' --rpc-url "$SEPOLIA_RPC_URL"
cast call "$USDCMOCK" 'totalSupply()(uint256)' --rpc-url "$SEPOLIA_RPC_URL"
cast call "$BOUNTY_FACTORY" 'treasury()(address)' --rpc-url "$SEPOLIA_RPC_URL"
cast call "$BOUNTY_FACTORY" 'token()(address)' --rpc-url "$SEPOLIA_RPC_URL"
cast call "$USDCMOCK" 'balanceOf(address)(uint256)' "$GOVERNED_ACCOUNT" --rpc-url "$SEPOLIA_RPC_URL"
cast call "$USDCMOCK" 'allowance(address,address)(uint256)' "$GOVERNED_ACCOUNT" "$BOUNTY_FACTORY" --rpc-url "$SEPOLIA_RPC_URL"
```

Return the Sepolia token and app factory addresses, deploy transaction hashes and blocks, governed Account address/mint receipt and policy setup receipts, public role addresses, and the allowance receipt. For Bloxchain rejection retain a failed receipt whose destination is the governed Account plus the rejected action and sending role. For a successful opening retain the request and approval hashes, request ID, calldata digest, successful inner execution, `BountyCreated`, matching USDCmock `Transfer` and official child address. Keep evaluator and participant signing keys local to their respective owners. Application code, public transactions and ENS updates follow their own evidence gates.

## Generate exact Bloxchain policy transactions

Use the official versions pinned in `package-lock.json`. The application policy grants each allowed action on both its execution function and the corresponding Bloxchain handler. The proposer holds the request action on `createFunded` and `executeWithTimeLock`. The reviewer holds approval and cancellation on the matching execution and handler selectors. The owner may request the bounded token allowance. The configured broadcaster sends the owner-signed setup batches.

1. Export `GOVERNED_OWNER`, `PROPOSER`, `REVIEWER`, `BROADCASTER`, `GOVERNED_ACCOUNT`, `USDCMOCK`, `BOUNTY_FACTORY`, and `SEPOLIA_RPC_URL`. Use distinct owner/proposer/reviewer addresses. The setup script fetches live state and prepares or simulates calldata without sending.
2. In the following owner-only commands, run the `guard` batch first and check its inner success. Then repeat with `STAGE=role`, after the first batch is confirmed. Generate a fresh typed-data message for each batch and inspect it before signing.

```bash
mkdir -p .agent-island-data
STAGE=guard
node scripts/prepare-governance.ts "$STAGE" > ".agent-island-data/$STAGE.json"
jq '.typedData' ".agent-island-data/$STAGE.json" > ".agent-island-data/$STAGE-typed.json"
DEADLINE=$(jq -r '.deadline' ".agent-island-data/$STAGE.json")
SIG=$(cast wallet sign --data --from-file ".agent-island-data/$STAGE-typed.json" --account "$OWNER_KEYSTORE")
node scripts/prepare-governance.ts "$STAGE" "$DEADLINE" "$SIG" > ".agent-island-data/$STAGE-send.json"
DATA=$(jq -r '.data' ".agent-island-data/$STAGE-send.json")
cast send "$GOVERNED_ACCOUNT" --data "$DATA" --account "$BROADCASTER_KEYSTORE" --rpc-url "$SEPOLIA_RPC_URL"
```

3. Request exactly the required ERC-20 allowance using the owner wallet. Obtain the operation ID from the on-chain `TransactionEvent`, inspect the request from an authorized role using `cast call --from`, and wait for the `releaseTime`. The local test observed successful execution of this call path.

```bash
ALLOWANCE=1500000001
APPROVAL_ARGS=$(cast abi-encode 'f(address,uint256)' "$BOUNTY_FACTORY" "$ALLOWANCE")
ALLOWANCE_SELECTOR=$(cast sig 'approve(address,uint256)')
ALLOWANCE_OPERATION=$(cast keccak AGENT_ISLAND_ALLOWANCE)
cast send "$GOVERNED_ACCOUNT" 'executeWithTimeLock(address,uint256,bytes4,bytes,uint256,bytes32)' \
  "$USDCMOCK" 0 "$ALLOWANCE_SELECTOR" "$APPROVAL_ARGS" 500000 "$ALLOWANCE_OPERATION" \
  --account "$OWNER_KEYSTORE" --rpc-url "$SEPOLIA_RPC_URL"
cast send "$GOVERNED_ACCOUNT" 'approveTimeLockExecution(uint256)' "$ALLOWANCE_OPERATION_ID" \
  --account "$REVIEWER_KEYSTORE" --rpc-url "$SEPOLIA_RPC_URL"
```

4. For a round, the authenticated proposer obtains the exact request `data` from `/v1/drafts/:id/governance/request`, then uses `cast send "$GOVERNED_ACCOUNT" --data "$REVIEWED_REQUEST_DATA" --account "$PROPOSER_KEYSTORE" --rpc-url "$SEPOLIA_RPC_URL"`. Register its receipt and operation ID through the API. Once G02 and the verified Sepolia reviewer path are ready, use only the reviewed approval `data` with `cast send "$GOVERNED_ACCOUNT" --data "$APPROVAL_DATA" --account "$REVIEWER_KEYSTORE" --rpc-url "$SEPOLIA_RPC_URL"`. The implemented reviewer prepares opening approval on Anvil. [G02 isolation and replay](../g02/README.md) passed locally. Sepolia opening approval remains disabled until the isolated preflight is integrated with the deployed reviewer path.

5. Keep the Bloxchain rejection and success evidence distinct. The local operator attempted `approveTimeLockExecution` from the proposer after release and observed `NoPermission`. The permitted reviewer transaction had a successful **inner** result and matching child and transfer. Check the current transaction and round status before any retries to avoid approving the wrong operation.

### Read-only catalog checkpoint

At public Sepolia block 12,268,847, the official BasicFactory had 1,919 runtime bytes. Its `implementation()` returned `0xcD82b509a099B69e612eBC8c20bBe9f900b17402`, and that template reported protocol version `1.1.0`. The pinned npm BasicFactory artifact used for local proof is 1,960 runtime bytes. The installed ABI answered the public getters. Treat the local role and execution proof as evidence for the installed package, and verify the exact owner-minted Account and role behavior before using the public path.
