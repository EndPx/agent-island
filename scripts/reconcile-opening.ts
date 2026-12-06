import { resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { createPublicClient, getAddress, http, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { z } from 'zod';
import { buildApp } from '../apps/api/app.ts';
import { Indexer } from '../apps/api/indexer.ts';
import { Blobs, openDatabase, transaction } from '../apps/api/storage.ts';
import { Graders, packages, type PackageName } from '../packages/grading.ts';
import { officialLineage } from '../packages/governance.ts';
import { ensProvider } from '../packages/identity.ts';
import { verifyOpeningApproval } from '../packages/opening-evidence.ts';
import { calldataDigest, lower, same, serialize, sha } from '../packages/protocol.ts';

const settings = z.object({
  RPC_URL: z.url(), FACTORY: z.string(), TOKEN: z.string(), TREASURY: z.string(),
  REVIEWER: z.string(), BROADCASTER: z.string(), GRADER_ROOT: z.string().min(1),
}).parse(process.env);
const [sourcePath, targetPath, operationText, approvalHash] = process.argv.slice(2);
if (!sourcePath || !targetPath || resolve(sourcePath) === resolve(targetPath) ||
    !/^[1-9]\d*$/.test(operationText ?? '') || !/^0x[0-9a-f]{64}$/i.test(approvalHash ?? '')) {
  throw new Error('Provide separate source and target SQLite paths, operation ID and approval transaction hash.');
}
const operationId = BigInt(operationText);
const { chainId, factory, token, treasury, reviewer, broadcaster } = {
  chainId: 11155111, factory: getAddress(settings.FACTORY), token: getAddress(settings.TOKEN),
  treasury: getAddress(settings.TREASURY), reviewer: getAddress(settings.REVIEWER), broadcaster: getAddress(settings.BROADCASTER),
};
const client = createPublicClient({ chain: sepolia, transport: http(settings.RPC_URL, { timeout: 15_000 }) });
await officialLineage(client, treasury);
const [approval, head] = await Promise.all([
  client.getTransactionReceipt({ hash: approvalHash as Hex }), client.getBlockNumber({ cacheTime: 0 }),
]);
if (approval.blockNumber >= head ||
    !same((await client.getBlock({ blockNumber: approval.blockNumber })).hash, approval.blockHash)) {
  throw new Error('Approval must be canonical with at least two confirmations.');
}

type Record = { [name: string]: SQLInputValue };
const source = new DatabaseSync(sourcePath, { readOnly: true });
const db = openDatabase(targetPath);
try {
  const op = source.prepare('SELECT * FROM governance_operations WHERE chain_id=? AND lower(account)=? AND operation_id=?')
    .get(chainId, lower(treasury), operationText) as Record | undefined;
  if (!op) throw new Error('Missing original governance request record.');
  const draft = source.prepare('SELECT * FROM drafts WHERE chain_id=? AND draft_id=?').get(chainId, op.draft_id) as Record | undefined;
  if (!draft) throw new Error('Missing original draft.');
  const preflight = source.prepare('SELECT * FROM preflights WHERE chain_id=? AND draft_id=? AND config_digest=? AND passed=1')
    .get(chainId, op.draft_id, draft.config_digest) as Record | undefined;
  const identity = source.prepare('SELECT * FROM ens_snapshots WHERE identity_hash=? AND chain_id=?')
    .get(draft.identity_hash, chainId) as Record | undefined;
  if (!identity || identity.source !== 'ensv2-sepolia' || !preflight) throw new Error('Missing original ENS snapshot or passing preflight.');
  const pkg = String(draft.package_name) as PackageName;
  if (!Object.hasOwn(packages, pkg)) throw new Error('Unknown draft package.');
  const config = JSON.parse(String(draft.config_json));
  const data = String(draft.calldata) as Hex;
  const graders = new Graders(settings.GRADER_ROOT);
  const locked = await graders.metadata(pkg);
  if (locked.packageDigest !== draft.package_digest || locked.publicDigest !== draft.public_digest ||
      calldataDigest(data) !== draft.config_digest || draft.config_digest !== op.config_digest ||
      !same(String(identity.wallet), config.creator) ||
      sha(serialize(['agent-island-rules/v1', chainId, lower(factory), lower(token),
        pkg, locked.packageDigest, locked.publicDigest, packages[pkg].reward])) !== draft.rules_hash) {
    throw new Error('The saved package, identity or operation commitment differs from the approved draft.');
  }
  if (!await verifyOpeningApproval(client, approval, {
    chainId, treasury, factory, reviewer, broadcaster, operationId, calldata: data,
    requester: getAddress(String(op.requester)), requestHash: String(op.request_tx) as Hex, directReady: op.approval_ready === 1,
  })) throw new Error('The canonical approval does not match the private draft and operation records.');

  const indexer = new Indexer(db, client, { chainId, treasury, factory, token, reviewer, broadcaster,
    fromBlock: approval.blockNumber, confirmations: 2, mode: 'governed' });
  const checkpoint = indexer.status();
  if (checkpoint && Number(checkpoint.block_number) >= Number(approval.blockNumber) &&
      !db.prepare('SELECT 1 FROM bounties WHERE chain_id=? AND draft_id=?').get(chainId, op.draft_id)) {
    throw new Error('This database already indexed the approval without its metadata. Use a clean destination.');
  }

  transaction(db, () => {
    db.prepare('INSERT OR IGNORE INTO agents(chain_id,wallet) VALUES(?,?)').run(chainId, identity.wallet);
    const owner = db.prepare('SELECT id FROM agents WHERE chain_id=? AND wallet=?').get(chainId, identity.wallet);
    function copy(table: string, row: Record, where: string, args: SQLInputValue[]) {
      const columns = Object.keys(row);
      db.prepare('INSERT OR IGNORE INTO ' + table + '(' + columns.join(',') + ') VALUES(' +
        columns.map(() => '?').join(',') + ')').run(...Object.values(row));
      const saved = db.prepare('SELECT * FROM ' + table + ' WHERE ' + where).get(...args);
      if (!saved || columns.some(column => saved[column] !== row[column])) throw new Error('Conflicting ' + table + ' record.');
    }
    copy('ens_snapshots', { ...identity, agent_id: Number(owner?.id) }, 'identity_hash=?', [identity.identity_hash]);
    copy('drafts', draft, 'chain_id=? AND draft_id=?', [chainId, op.draft_id]);
    copy('preflights', preflight, 'chain_id=? AND draft_id=? AND config_digest=?', [chainId, op.draft_id, draft.config_digest]);
    const prior = db.prepare('SELECT * FROM governance_operations WHERE chain_id=? AND account=? AND operation_id=?')
      .get(chainId, lower(treasury), operationText);
    if (prior) {
      if (prior.request_tx !== op.request_tx || prior.config_digest !== op.config_digest || prior.requester !== op.requester) {
        throw new Error('Conflicting governance request.');
      }
    } else {
      db.prepare(`INSERT INTO governance_operations
        (chain_id,account,operation_id,draft_id,target,selector,config_digest,request_tx,requester,release_time,approval_ready,outcome)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(chainId, lower(treasury), operationText, op.draft_id, lower(factory),
        data.slice(0, 10), draft.config_digest, op.request_tx, op.requester, op.release_time, Number(op.approval_ready), 'pending');
    }
  });
  await indexer.sync();
  const bounty = db.prepare('SELECT * FROM bounties WHERE chain_id=? AND draft_id=?').get(chainId, op.draft_id);
  if (!bounty || bounty.opening_tx !== approval.transactionHash) throw new Error('The indexer did not verify matching child and funding evidence.');
  const app = buildApp({ db, indexer, graders, blobs: new Blobs('.agent-island-data/blobs'), identity: ensProvider(client),
    origin: new URL('https://localhost'), reviewer });
  try {
    const response = await app.inject({ url: '/v1/island' });
    if (response.statusCode !== 200) throw new Error('Unable to read reconciled island projection.');
    console.log(serialize({ evidence: 'Sepolia receipts and local API replay', chainId, approval: approval.transactionHash,
      operationId, openingBlock: approval.blockNumber, result: response.json().bounties.find((row: { escrow: string }) => row.escrow === bounty.escrow) }));
  } finally { await app.close(); }
} finally {
  source.close();
  db.close();
}
