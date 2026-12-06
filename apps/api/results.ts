import type { DatabaseSync } from 'node:sqlite';
import type { Address, Hex } from 'viem';
import { Graders, isLoopbackAnvil, type GradeRow, type PackageName } from '../../packages/grading.ts';
import { escrowAbi, lower, same, serialize } from '../../packages/protocol.ts';
import { Indexer } from './indexer.ts';
import { Blobs, now } from './storage.ts';

type EntryRow = { wallet: Address; source_hash: Hex; identity_hash: Hex; revision: string; block_number: number; tx_index: number; log_index: number };

export async function isolatedReport(db: DatabaseSync, indexer: Indexer, graders: Graders, blobs: Blobs, address: Address, sepoliaActivated = false) {
  const escrow = lower(address);
  const { client, cfg } = indexer;
  const { chainId } = cfg;
  const enabled = chainId === 31337 && isLoopbackAnvil(client.transport.url) ||
    chainId === 11155111 && cfg.mode === 'governed' && sepoliaActivated;
  if (!enabled || await client.getChainId() !== chainId) {
    throw new Error('Isolated grading is unavailable on this network');
  }
  if (!graders.isolatedLocal) throw new Error('Local isolated runner is unavailable');
  const bounty = db.prepare(`SELECT b.*,d.package_name,d.package_digest,d.public_digest FROM bounties b
    JOIN drafts d ON b.chain_id=d.chain_id AND b.draft_id=d.draft_id WHERE b.chain_id=? AND b.escrow=?`)
    .get(chainId, escrow) as { submit_until: string; finalize_until: string; rules_hash: Hex; package_name: PackageName;
      package_digest: Hex; public_digest: Hex; opening_block: number } | undefined;
  if (!bounty) throw new Error('Bounty lacks an approved grader package');
  if (chainId === 11155111) {
    const locked = await graders.metadata(bounty.package_name);
    if (locked.packageDigest !== bounty.package_digest || locked.publicDigest !== bounty.public_digest) {
      throw new Error('Indexed bounty uses a different grader package');
    }
  }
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
  const rows = db.prepare(`WITH revisions AS (
    SELECT e.*, ROW_NUMBER() OVER (
      PARTITION BY wallet ORDER BY block_number DESC,tx_index DESC,log_index DESC
    ) AS canonical_rank FROM entry_revisions e WHERE chain_id=? AND escrow=? AND block_number<=?
  ) SELECT * FROM revisions WHERE canonical_rank=1 ORDER BY block_number,tx_index,log_index`)
    .all(chainId, escrow, Number(cutoff)) as EntryRow[];
  const grant = db.prepare(`SELECT a.bytes FROM artifact_grants g JOIN artifacts a ON a.hash=g.hash
    WHERE g.chain_id=? AND g.escrow=? AND g.identity_hash=? AND g.hash=?`);
  const registrations = await Promise.all(rows.map(async entry => {
    const artifact = grant.get(chainId, escrow, entry.identity_hash, entry.source_hash);
    if (!artifact) throw new Error('Registered source is missing its artifact grant');
    const source = await blobs.get(entry.source_hash);
    if (source.length !== artifact.bytes) throw new Error('Registered source byte length mismatch');
    return {
      wallet: entry.wallet, blockNumber: entry.block_number, transactionIndex: entry.tx_index, logIndex: entry.log_index,
      registeredSha256: entry.source_hash.slice(2), source: 'solution.mjs', sourceBase64: source.toString('base64'),
    };
  }));
  const report = await graders.gradeRegistered(bounty.package_name, { cutoffBlock: Number(cutoff), registrations });

  const summarize = (row: GradeRow) => ({
    wallet: row.wallet, position: row.position, sourceHash: '0x' + row.sourceSha256,
    sourceBytes: row.sourceBytes, publicPassed: row.publicPassed, finalPassed: row.finalPassed, rank: row.rank, reason: row.reason,
  });
  const reportHash = ('0x' + report.reportSha256) as Hex;
  if (!/^0x[a-f0-9]{64}$/.test(reportHash)) throw new Error('Malformed grader report hash');
  const leaderboard = report.leaderboard.map(summarize);
  const disqualified = report.disqualified.map(summarize);
  const summary = { status: report.status, reportHash, verifiedRunners: chainId === 31337 ? 'isolated-local-replay' : 'isolated-host-replay', leaderboard, disqualified };
  const winner = report.winner;
  const registered = winner && rows.find(row => row.wallet === lower(winner.wallet) &&
    row.block_number === winner.position.blockNumber && row.tx_index === winner.position.transactionIndex &&
    row.log_index === winner.position.logIndex);
  if (winner && (!registered || '0x' + winner.sourceSha256 !== registered.source_hash)) {
    throw new Error('Grade winner does not match the indexed registered revision');
  }
  const latestAnchor = await client.getBlock({ blockNumber: anchor.number });
  if (!same(anchor.hash, latestAnchor.hash)) throw new Error('Chain changed during grading');
  const latest = await client.getBlock();
  if (latest.timestamp >= BigInt(bounty.finalize_until) ||
      await client.readContract({ address: escrow, abi: escrowAbi, functionName: 'state', blockNumber: latest.number }) !== 0) {
    throw new Error('The finalization window ended during grading');
  }
  db.prepare(`INSERT INTO reports(chain_id,escrow,report_hash,published_json,created_at,anchor_block,anchor_hash)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(chain_id,escrow,report_hash) DO UPDATE SET
    stale=0, anchor_block=excluded.anchor_block, anchor_hash=excluded.anchor_hash`)
    .run(chainId, escrow, reportHash, serialize(summary), now(), Number(anchor.number), anchor.hash);
  return { summary, verdict: registered ? {
    rulesHash: bounty.rules_hash, winner: registered.wallet, revision: BigInt(registered.revision),
    sourceHash: registered.source_hash, reportHash,
  } : null };
}
