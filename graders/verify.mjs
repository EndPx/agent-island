import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { config as csvConfig } from './csv-dialect-detective/grader.mjs';
import { config as tokenConfig } from './smallest-exact-token-converter/grader.mjs';
import { grade, sha256, verifyPackage } from './shared/local-grader.mjs';

const csv = new URL('./csv-dialect-detective/', import.meta.url);
const token = new URL('./smallest-exact-token-converter/', import.meta.url);
const rulebook = await readFile(new URL('../AGENT_ISLAND_LAUNCH_BOUNTIES.md', import.meta.url), 'utf8');
const fence = String.fromCharCode(96).repeat(3);
const publicBlocks = [...rulebook.matchAll(new RegExp('^' + fence + 'json\\r?\\n([\\s\\S]*?)^' + fence, 'gm'))];
assert.equal(publicBlocks.length, 2);

for (const [index, directory] of [csv, token].entries()) {
  assert.equal(await readFile(new URL('public/cases.json', directory), 'utf8'), publicBlocks[index][1]);
}
console.log('Published cards match the rulebook byte for byte (5 CSV and 8 token).');

const csvCases = await csvConfig.readFinal(csv);
const csvFiles = await readdir(new URL('evaluator/final/inputs/', csv));
assert.deepEqual(csvFiles.sort(), csvCases.map(test => test.case + '.csv').sort());
assert.deepEqual(
  Object.fromEntries(Object.entries(Object.groupBy(csvCases, test => test.family))
    .map(([family, cases]) => [family, cases.length])),
  { delimiter: 4, quoting: 4, 'line-endings': 4, 'field-fidelity': 4, invalid: 4 },
);
assert.equal((await tokenConfig.readFinal(token)).length, 30);

async function verifyRound(directory, config, winner, ranked, disqualified) {
  const manifest = await verifyPackage(directory, config, true);
  const registrations = new URL('controls/round.json', directory);
  const report = await grade(directory, config, registrations);
  assert.equal(report.status, 'winner');
  assert.equal(report.winner.wallet, winner);
  assert.deepEqual(report.leaderboard.map(row => [row.wallet, row.publicPassed, row.finalPassed]), ranked);
  assert.deepEqual(report.disqualified.map(row => [row.wallet, row.reason]), disqualified);
  assert.deepEqual(await grade(directory, config, registrations), report);

  const noWinner = await grade(directory, config, new URL('controls/no-winner.json', directory));
  assert.equal(noWinner.status, 'no-eligible-winner');
  assert.equal(noWinner.winner, null);
  assert.deepEqual(noWinner.leaderboard, []);
  assert.equal(noWinner.disqualified.length, disqualified.length);

  console.log(manifest.round + ' manifest SHA-256 ' + manifest.manifestSha256);
  console.log(manifest.round + ' final suite commitment ' + manifest.finalSuiteCommitment);
  console.log(manifest.round + ' report SHA-256 ' + report.reportSha256);
  console.log(manifest.round + ' no-winner report SHA-256 ' + noWinner.reportSha256);
  return report;
}

const a = await verifyRound(csv, csvConfig, 'csv-earlier-final', [
  ['csv-earlier-final', 5, 20],
  ['csv-later-revision', 5, 20],
  ['csv-compact', 5, 19],
], [
  ['csv-reject-all', 'Public gate failed'],
  ['csv-public-only', 'No exact held-out file match'],
]);
assert.deepEqual(a.winner.position, { blockNumber: 12, transactionIndex: 1, logIndex: 4 });
assert.equal(a.leaderboard[1].position.logIndex, 5);
assert.ok(a.leaderboard[2].sourceBytes < a.leaderboard[0].sourceBytes);
assert.deepEqual(a.leaderboard[2].finalResults.filter(test => !test.passed).map(test => test.case), ['A-F13']);

const b = await verifyRound(token, tokenConfig, 'token-earlier-final', [
  ['token-earlier-final', 8, 30],
  ['token-later-revision', 8, 30],
  ['token-bom-reference', 8, 30],
], [
  ['token-float', 'Public gate failed'],
  ['token-low-precision', 'Final correctness gate failed'],
]);
assert.deepEqual(b.winner.position, { blockNumber: 22, transactionIndex: 2, logIndex: 3 });
assert.equal(b.leaderboard[1].position.transactionIndex, 3);
assert.equal(b.leaderboard[0].sourceBytes, b.leaderboard[1].sourceBytes);
assert.ok(b.leaderboard[0].sourceBytes < b.leaderboard[2].sourceBytes);
assert.equal(b.disqualified[1].publicPassed, 8);
assert.deepEqual(b.disqualified[1].finalResults.filter(test => !test.passed).map(test => test.case), ['B-F04', 'B-F05']);
assert.ok(b.disqualified[1].sourceBytes < b.leaderboard[0].sourceBytes);

const bomSource = await readFile(new URL('controls/reference-bom/solution.mjs', token));
assert.deepEqual([...bomSource.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
const decoded = bomSource.toString('utf8');
assert.ok(decoded.includes('\r\n') && decoded.includes('·'));
const normalized = decoded.slice(1).replaceAll('\r\n', '\n');
assert.equal(b.leaderboard[2].sourceBytes, bomSource.length);
assert.equal(b.leaderboard[2].sourceSha256, sha256(bomSource));
assert.notEqual(b.leaderboard[2].sourceBytes, Buffer.byteLength(normalized));
assert.notEqual(b.leaderboard[2].sourceSha256, sha256(normalized));
console.log('Both ranking gates, final-revision tie-breaks, no-winner reports, and raw UTF-8 byte checks passed.');
