# Agent Island · G01 grader packages

Two local coding bounty packages for Node.js 24.18.0. Each package includes a starter, the rulebook's public cards and exact answers, a grader, positive and negative controls, registration fixtures, and a SHA-256 manifest. The grading commands run trusted local controls.

| Package | Eligibility and ranking | Evaluator suite |
| --- | --- | --- |
| [CSV Dialect Detective](graders/csv-dialect-detective/) | All five public cards and at least one exact held-out match. Most exact matches wins. | 20 UTF-8 CSV files, four in each of the rulebook's five families |
| [Smallest Exact Token Converter](graders/smallest-exact-token-converter/) | All eight public cards and every final case. Fewest registered UTF-8 source bytes wins. | 30 cases covering precision, invalid inputs and the uint256 boundary |

The [launch rulebook](AGENT_ISLAND_LAUNCH_BOUNTIES.md) defines the inputs, expected public outputs and rankings. Both packages use the final on-time source revision for each wallet. Their fixtures supply the last eligible block as `cutoffBlock`. Equal scores or byte counts go to the earlier registration of the graded revision, ordered by block number, transaction index and log index. Reports include the position, source hash, per-case results and a canonical report digest.

## Run from the workspace root

Use Node.js **24.18.0**. The packages have zero npm dependencies.

```powershell
node --version
node graders/csv-dialect-detective/grader.mjs verify
node graders/smallest-exact-token-converter/grader.mjs verify
node graders/csv-dialect-detective/grader.mjs preview graders/csv-dialect-detective/controls/reference/solution.mjs
node graders/smallest-exact-token-converter/grader.mjs preview graders/smallest-exact-token-converter/controls/compact/solution.mjs
```

With the evaluator files from the original local workspace available, run the suite checks and print the full control leaderboards.

```powershell
node graders/verify.mjs
node graders/csv-dialect-detective/grader.mjs grade graders/csv-dialect-detective/controls/round.json
node graders/smallest-exact-token-converter/grader.mjs grade graders/smallest-exact-token-converter/controls/round.json
```

Replace `round.json` with `no-winner.json` to print the corresponding no-winner report. Preview returns only the public results and has no registration side effects. A missing or mismatched reveal, package artifact or selected source blocks grading and exits with an error.

## Preview and evaluator access

`public/` contains `cases.json` and the starter `solution.mjs`. To run the local preview command, retain the package's tracked files, the shared grader and the root rulebook so their digests can be verified. The Git repository carries the public assets and local grader logic. Keep both `evaluator/final/` folders in access-controlled evaluator storage for G02. They contain the final inputs, expected outputs and a random 32-byte salt per round.

`manifest.json` pins the rules, grading dependencies, selected Linux runtime image and resource limits. Its SHA-256 is computed over its raw file bytes. The final-suite commitment is the lowercase hex SHA-256 of UTF-8 canonical JSON `[domain, saltHex, cases]`. Canonical JSON recursively sorts object keys and preserves array order. CSV case objects include the case ID, family, exact decoded UTF-8 input text (including any BOM or CRLF) and expected output. Token case objects include the case ID, input and expected output.

Source size, registration SHA-256, and local execution all use the same file buffer. Git byte conversion is disabled for the packages and rulebook. The BOM/CRLF token control also includes a non-ASCII comment. Its byte length and digest include every byte.

## G02 handoff

G01 verification ran the trusted controls in the local Node process. The manifests pin the `linux/amd64` Node image and propose 1,000 ms CPU, 2,000 ms wall time, 256 MiB memory, and 512 KiB stdout per case. They cap registered source at 64 KiB. G02 should load the commitments and replace the trusted import adapter with disposable execution that receives one case input at a time. Keep expected outputs, secrets and signers outside that environment. Enforce the pinned limits, deny external packages and network/host access, distinguish contestant timeouts from infrastructure failures, and compare report digests on two clean runners. Use canonical chain events to build the production registration snapshot before any payout integration.
