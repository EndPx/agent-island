import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPublicClient, http, type Address, type Hex } from 'viem';
import { foundry } from 'viem/chains';
import { Indexer } from '../apps/api/indexer.ts';
import { openDatabase } from '../apps/api/storage.ts';
import { lower } from '../packages/protocol.ts';

test('refund projection records the canonical token transfer and original treasury', async () => {
  const rpc = process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:18545';
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(rpc)) throw new Error('Use a local Anvil URL.');
  const trace = JSON.parse(await readFile('.agent-island-data/anvil-trace.json', 'utf8')) as {
    treasury: Address; token: Address; factory: Address; c: Address; createFromBlock: string;
    trace: { refundC: { hash: Hex }; refundCAgain: { hash: Hex } };
  };
  const dir = await mkdtemp('.agent-island-data/refund-test-');
  const db = openDatabase(join(dir, 'refund.sqlite'));
  try {
    const cfg = { chainId: 31337, fromBlock: BigInt(trace.createFromBlock), treasury: trace.treasury,
      factory: trace.factory, token: trace.token, confirmations: 2, mode: 'anvil-fixture' as const };
    const client = createPublicClient({ chain: foundry, transport: http(rpc) });
    const indexer = new Indexer(db, client, cfg);
    await indexer.sync();
    const refund = db.prepare('SELECT * FROM settlements WHERE chain_id=? AND escrow=?').get(31337, lower(trace.c));
    assert.equal(refund?.kind, 'refunded');
    assert.equal(refund?.amount, '1');
    assert.equal(refund?.recipient, lower(trace.treasury));
    assert.equal(refund?.tx_hash, trace.trace.refundC.hash);
    assert.equal(db.prepare('SELECT count(*) n FROM chain_events WHERE tx_hash=? AND event=?')
      .get(refund.tx_hash, 'Transfer')?.n, 1);
    assert.equal(db.prepare('SELECT count(*) n FROM chain_events WHERE tx_hash=?')
      .get(trace.trace.refundCAgain.hash)?.n, 0);
  } finally { db.close(); }
});
