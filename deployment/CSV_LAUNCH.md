# CSV Dialect Detective Sepolia evidence

Operation 9 opened the existing [CSV escrow](https://sepolia.etherscan.io/address/0x2D314557eAf108239B8b3Db4e05FE48C404E1bE7). The funded reward is `1000000000` USDCmock atomic units. The contract sets submission cutoff to 6 December 2026, 20:00 WIB and finalization cutoff to 23:30 WIB. Check the latest block time and escrow state before preparing any transaction.

| Event | Evidence |
| --- | --- |
| Bounded treasury allowance activated | [Receipt](https://sepolia.etherscan.io/tx/0xe723f5929841bde6521cbebb1f2663faf40e5b0f926082451b25f67e7a90c18d) |
| Canonical Requester opening request | [Receipt](https://sepolia.etherscan.io/tx/0x2ecf550245af230724ec1fbcbea71a1280ff18c093d15206c553ed505b8c3929) |
| Reviewer EIP-712 approval relayed by the Broadcaster | [Completed inner operation, child and funding](https://sepolia.etherscan.io/tx/0xcab1632943e66267ed9ff65d76fd78e054095bcd9293d523a3df1eacc1772ceb) |
| Requester approval attempt after operation completion | [Reverted transaction](https://sepolia.etherscan.io/tx/0x438218b97fa59fc528ace21d706285d6f4f106125cdd4ac14a779d4c1afce588) |

The reverted receipt was mined after operation 9 completed. A historical call before the approved transaction, when the operation was Pending, reproduced Bloxchain `NoPermission`. The call is read-only evidence of role enforcement in that earlier state.

## Reconcile a fresh database

Keep the original local request database private. The command copies only the exact draft, preflight, associated ENS snapshot, and governance request after validating the public approval. It reconstructs the funded bounty from canonical receipts. It does not copy sessions, signatures, or a pre-existing payout projection.

```powershell
$env:RPC_URL = 'https://ethereum-sepolia-rpc.publicnode.com'
$env:FACTORY = '0xc8EDAcA6754E3A192137249383fa100810C6E1C8'
$env:TOKEN = '0x770Eec8b88B8B5A840f699a248617462d4De8552'
$env:TREASURY = '0x7587a32317d53b6f37729E32E90f2E629078E51b'
$env:REVIEWER = '0x7240512D996bb5e72C5c001D61Cf660A06665429'
$env:BROADCASTER = '0x28c6c5917aC693D121A016ee1E7B32Aa2Dd72212'
$env:GRADER_ROOT = '.local'
node scripts/reconcile-opening.ts .agent-island-data/csv-request-sepolia.sqlite .agent-island-data/csv-projection.sqlite 9 0xcab1632943e66267ed9ff65d76fd78e054095bcd9293d523a3df1eacc1772ceb
```

Use the target path as `DB_PATH` and set `START_BLOCK=12278625` when starting the [Sepolia viewer API](SEPOLIA_VIEWER_HANDOFF.md) for this round. A destination that already skipped the opening without its metadata must be replaced with a fresh destination path. Repeating the command against a successfully reconciled destination is idempotent.

**Verification:** The public receipt and contract reads were checked on Sepolia. Two reconciliations into a clean local database produced the same `/v1/island` bounty. A local browser connected to that Sepolia-backed API and opened the exact escrow with its funding receipt link. Public HTTPS and live payout are separate gates.
