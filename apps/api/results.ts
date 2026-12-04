import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Address, Hex } from 'viem';
import { Graders, type PackageName } from '../../packages/grading.ts';
import { escrowAbi, lower, same, serialize } from '../../packages/protocol.ts';
import { Indexer } from './indexer.ts';
import { now } from './storage.ts';

type GradeRow = { wallet: Address; position: { blockNumber: number; transactionIndex: number; logIndex: number };
  sourceSha256: string; sourceBytes: number; publicPassed: number; finalPassed: number; rank?: number; reason?: string };
type GradeReport = { status: string; reportSha256: string; leaderboard: GradeRow[]; disqualified: GradeRow[]; winner: GradeRow | null };
type EntryRow = { wallet: Address; source_hash: Hex; revision: string; block_number: number; tx_index: number; log_index: number };

export async function trustedReport(db: DatabaseSync, indexer: Indexer, graders: Graders, address: Address) {
  const escrow = lower(address);
  const { client, cfg } = indexer;
  const { chainId } = cfg;
  if (chainId !== 31337) throw new Error('Final grading requires isolated runners on Sepolia');
  const bounty = db.prepare(`SELECT b.*,d.package_name FROM bounties b
    JOIN drafts d ON b.chain_id=d.chain_id AND b.draft_id=d.draft_id WHERE b.chain_id=? AND b.escrow=?`)
    .get(chainId, escrow) as { submit_until: string; finalize_until: string; rules_hash: Hex; package_name: PackageName; opening_block: number } | undefined;
  if (!bounty) throw new Error('Bounty lacks an approved grader package');
  const checkpoint = indexer.status();
  if (!checkpoint) throw new Error('Wait for a canonical indexer checkpoint');
  const stable = await client.getBlock({ blockNumber: BigInt(checkpoint.block_number as number) });
  if (!same(stable.hash, String(checkpoint.block_hash)) || stable.timestamp < BigInt(bounty.submit_until) ||
      stable.timestamp >= BigInt(bounty.finalize_until)) throw new Error('The canonical checkpoint is outside the final grading window');
  let left = BigInt(bounty.opening_block);
  let right = stable.number;
  while (left < right) {
    const middle = (left + right) / 2n;
    const block = await client.getBlock({ blockNumber: middle });
    if (block.timestamp < BigInt(bounty.submit_until)) left = middle + 1n;
    else right = middle;
  }
  const anchor = await client.getBlock({ blockNumber: left });
  const cutoff = anchor.number - 1n;
  const confirmed = await client.readContract({ address: escrow, abi: escrowAbi, functionName: 'state', blockNumber: anchor.number });
  if (confirmed !== 0) throw new Error('Round is already settled');
  const rows = db.prepare(`SELECT e.* FROM entry_revisions e WHERE chain_id=? AND escrow=? AND block_number<=?
    ORDER BY block_number,tx_index,log_index`).all(chainId, escrow, Number(cutoff)) as EntryRow[];
  const registrations = await Promise.all(rows.map(async entry => ({
    wallet: entry.wallet, blockNumber: entry.block_number, transactionIndex: entry.tx_index, logIndex: entry.log_index,
    source: await graders.trustedSourceLocation(bounty.package_name, entry.source_hash),
    registeredSha256: entry.source_hash.slice(2),
  })));
  const directory = await mkdtemp(join(tmpdir(), 'agent-island-grade-'));
  const file = join(directory, 'registrations.json');
  let report: GradeReport;
  try {
    await writeFile(file, serialize({ cutoffBlock: Number(cutoff), registrations }), { mode: 0o600 });
    report = await graders.gradeReplay(bounty.package_name, file) as GradeReport;
  } finally {
    await unlink(file).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  }

  const summarize = (row: GradeRow) => ({
    wallet: row.wallet, position: row.position, sourceHash: '0x' + row.sourceSha256,
    sourceBytes: row.sourceBytes, publicPassed: row.publicPassed, finalPassed: row.finalPassed, rank: row.rank, reason: row.reason,
  });
  const reportHash = ('0x' + report.reportSha256) as Hex;
  if (!/^0x[a-f0-9]{64}$/.test(reportHash)) throw new Error('Malformed grader report hash');
  const leaderboard = report.leaderboard.map(summarize);
  const disqualified = report.disqualified.map(summarize);
  const summary = { status: report.status, reportHash, verifiedRunners: 'trusted-local-replay', leaderboard, disqualified };
  const winner = report.winner;
  const registered = winner && rows.find(row => row.wallet === lower(winner.wallet) &&
    row.block_number === winner.position.blockNumber && row.tx_index === winner.position.transactionIndex &&
    row.log_index === winner.position.logIndex);
  if (winner && (!registered || '0x' + winner.sourceSha256 !== registered.source_hash)) {
    throw new Error('Grade winner does not match the indexed registered revision');
  }
  const latestAnchor = await client.getBlock({ blockNumber: anchor.number });
  if (!same(anchor.hash, latestAnchor.hash)) throw new Error('Chain changed during grading');
  db.prepare(`INSERT INTO reports(chain_id,escrow,report_hash,published_json,created_at,anchor_block,anchor_hash)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(chain_id,escrow,report_hash) DO UPDATE SET
    stale=0, anchor_block=excluded.anchor_block, anchor_hash=excluded.anchor_hash`)
    .run(chainId, escrow, reportHash, serialize(summary), now(), Number(anchor.number), anchor.hash);
  return { summary, verdict: registered ? {
    rulesHash: bounty.rules_hash, winner: registered.wallet, revision: BigInt(registered.revision),
    sourceHash: registered.source_hash, reportHash,
  } : null };
}
