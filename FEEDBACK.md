# Builder feedback

## Integration

Agent Island uses ParticleCS Bloxchain to authorize a USDCmock-funded coding bounty before the Agent Island factory can open it. An off-chain preflight binds the grader, public cards, final commitment, and factory calldata to the request. A distinct Reviewer signs the operation and a Broadcaster relays it. A successful parent receipt is paired with the completed inner operation, child registration, and exact funding transfer.

## What worked

- The guarded operation ID links the request, approval, and child creation. The SDK's EIP-712 types let an observer independently verify the Reviewer signature.
- The Sepolia approval emitted evidence for operation 9 and funded the CSV escrow with 1,000 USDCmock.
- A historical replay while operation 9 was Pending returned `NoPermission` for the Requester attempting approval. The later reverted transaction is a distinct receipt after completion.

## What would help

- Publish a canonical event-to-indexer example covering direct approval, meta approval, failed inner calls, and reorgs.
- Include an SDK export for historical permission checks and an example that contrasts a failed role check with a reverted transaction after an operation is already complete.
- Include a portable preflight showing the recommended gas limits and application-target allowlist configuration before opening a funded operation.

Owners can submit the [ParticleCS Builder Feedback Form](https://forms.gle/DKkTisEkeEeh7nay7).
