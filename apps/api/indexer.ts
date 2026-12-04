import type { DatabaseSync } from 'node:sqlite';
import { parseEventLogs, type Abi, type Address, type Hex, type PublicClient, type TransactionReceipt } from 'viem';
import { assertOperation, governanceEvents, operation } from '../../packages/governance.ts';
import { escrowAbi, factoryAbi, lower, same, serialize, tokenAbi } from '../../packages/protocol.ts';
import { feed, now, transaction } from './storage.ts';

export type ChainSettings = {
  chainId: number; fromBlock: bigint; factory: Address; treasury: Address; token: Address;
  confirmations: number; mode: 'governed' | 'anvil-fixture'; reviewer?: Address;
};
type Event<T> = { address: Address; logIndex: number; args: T };
type Opening = { draftId: Hex; escrow: Address; creator: Address; rulesHash: Hex; token: Address;
  reward: bigint; submitUntil: bigint; finalizeUntil: bigint };
type Entry = { wallet: Address; revision: bigint; sourceHash: Hex; identityHash: Hex };
type Prize = { winner: Address; revision: bigint; sourceHash: Hex; reportHash: Hex; amount: bigint };
type Refund = { treasury: Address; amount: bigint };
type Transfer = { from: Address; to: Address; value: bigint };
type GovRow = { operation_id: string; draft_id: Hex; approval_ready: number; requester: Address; request_tx: Hex; calldata: Hex };

const events = <T>(receipt: TransactionReceipt, abi: Abi, eventName: string) =>
  parseEventLogs({ abi, eventName, logs: receipt.logs }) as unknown as Event<T>[];

export class Indexer {
  private active: Promise<void> | null = null;
  private readonly db: DatabaseSync;
  readonly client: PublicClient;
  readonly cfg: ChainSettings;
  constructor(db: DatabaseSync, client: PublicClient, cfg: ChainSettings) {
    this.db = db;
    this.client = client;
    this.cfg = cfg;
    if (cfg.mode === 'anvil-fixture' && cfg.chainId !== 31337) throw new Error('Fixture mode requires Anvil');
    if (cfg.confirmations < 2) throw new Error('Require at least two canonical confirmations');
    const { chainId, factory, token, treasury } = cfg;
    db.prepare('INSERT OR IGNORE INTO chain_mounts VALUES(?,?,?,?)').run(chainId, lower(factory), lower(token), lower(treasury));
    const previous = db.prepare('SELECT * FROM chain_mounts WHERE chain_id=?').get(chainId);
    if (previous?.factory !== lower(factory) || previous?.token !== lower(token) || previous?.treasury !== lower(treasury)) {
      throw new Error('Database is already bound to another deployment on this chain');
    }
  }

  status() {
    return this.db.prepare('SELECT * FROM checkpoints WHERE chain_id=? AND stream=?')
      .get(this.cfg.chainId, 'market');
  }

  sync() {
    this.active ??= this.tick().finally(() => { this.active = null; });
    return this.active;
  }

  private async tick() {
    const { chainId, fromBlock, confirmations, factory, treasury } = this.cfg;
    const head = await this.client.getBlockNumber({ cacheTime: 0 });
    if (await this.client.getChainId() !== chainId) throw new Error('Indexer RPC returned the wrong chain');
    const delay = BigInt(confirmations - 1);
    if (head < delay || head - delay < fromBlock) return;
    const safe = head - delay;
    const stableBlock = await this.client.getBlock({ blockNumber: safe });
    const finalized = chainId === 11155111 ? (await this.client.getBlock({ blockTag: 'finalized' })).number : null;
    const existing = this.status();
    let start = fromBlock;
    if (existing) {
      const oldHeight = BigInt(existing.block_number as number);
      const canonical = oldHeight <= safe && same(
        (await this.client.getBlock({ blockNumber: oldHeight })).hash, String(existing.block_hash),
      );
      if (canonical) {
        start = oldHeight + 1n;
      } else {
        const blockHashes = new Map<number, Hex>();
        const stillCanonical = async (block: number, hash: string) => {
          if (BigInt(block) > safe) return false;
          if (!blockHashes.has(block)) blockHashes.set(block, (await this.client.getBlock({ blockNumber: BigInt(block) })).hash);
          return same(blockHashes.get(block)!, hash);
        };
        const obsoleteFeed: number[] = [];
        for (const row of this.db.prepare("SELECT seq,payload FROM feed_items WHERE chain_id=? AND origin='chain'").all(chainId)) {
          const event = JSON.parse(String(row.payload)) as { block: number; blockHash: Hex };
          if (!event.blockHash || !await stillCanonical(event.block, event.blockHash)) obsoleteFeed.push(Number(row.seq));
        }
        const obsoleteReports: string[] = [];
        for (const row of this.db.prepare('SELECT report_hash,anchor_block,anchor_hash FROM reports WHERE chain_id=? AND stale=0').all(chainId)) {
          if (!await stillCanonical(Number(row.anchor_block), String(row.anchor_hash))) obsoleteReports.push(String(row.report_hash));
        }
        transaction(this.db, () => {
          this.db.prepare('DELETE FROM bounties WHERE chain_id=?').run(chainId);
          for (const report of obsoleteReports) this.db.prepare('UPDATE reports SET stale=1 WHERE chain_id=? AND report_hash=?').run(chainId, report);
          this.db.prepare('DELETE FROM chain_events WHERE chain_id=?').run(chainId);
          for (const seq of obsoleteFeed) this.db.prepare('DELETE FROM feed_items WHERE chain_id=? AND seq=?').run(chainId, seq);
          this.db.prepare('DELETE FROM checkpoints WHERE chain_id=? AND stream=?').run(chainId, 'market');
          this.db.prepare("UPDATE governance_operations SET outcome='stale',outcome_tx=NULL,outcome_actor=NULL,child=NULL,amount=NULL,outcome_block=NULL WHERE chain_id=?").run(chainId);
          feed(this.db, chainId, 'reorg:' + existing.block_hash, 'indexer', 'CHAIN_REORG', null, { fromBlock: fromBlock.toString() });
        });
      }
    }

    for (let first = start; first <= safe; first += 100n) {
      const last = first + 99n < safe ? first + 99n : safe;
      const tip = await this.client.getBlock({ blockNumber: last });
      const factoryLogs = await this.client.getLogs({ address: factory, fromBlock: first, toBlock: last });
      const openingEvents = parseEventLogs({ abi: factoryAbi, eventName: 'BountyCreated', logs: factoryLogs }) as unknown as Event<Opening>[];
      const known = this.db.prepare('SELECT escrow FROM bounties WHERE chain_id=?').all(chainId).map(row => row.escrow as Address);
      const children = [...new Set([...known, ...openingEvents.map(event => lower(event.args.escrow))])];
      const escrowLogs = children.length === 0 ? [] :
        await this.client.getLogs({ address: children, fromBlock: first, toBlock: last });
      const governedLogs = this.cfg.mode === 'governed' ? await this.client.getLogs({ address: treasury, fromBlock: first, toBlock: last }) : [];
      const logs = [...factoryLogs, ...escrowLogs, ...governedLogs].sort((a, b) =>
        Number(a.blockNumber - b.blockNumber) || a.transactionIndex - b.transactionIndex || a.logIndex - b.logIndex);
      const batch: (() => void)[] = [];
      const batchBounties = new Map<string, Opening>();
      for (const hash of new Set(logs.map(log => log.transactionHash))) {
        const receipt = await this.client.getTransactionReceipt({ hash });
        assertCanonicalReceipt(receipt, logs.find(log => log.transactionHash === hash)!.blockHash);
        const changes = await this.project(receipt, batchBounties);
        batch.push(...changes);
      }
      const canonicalTip = await this.client.getBlock({ blockNumber: last });
      if (!same(tip.hash, canonicalTip.hash)) throw new Error('Chain changed while indexing; retry required');
      transaction(this.db, () => {
        batch.forEach(commit => commit());
        this.db.prepare(`INSERT INTO checkpoints VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(chain_id,stream) DO UPDATE SET block_number=excluded.block_number,block_hash=excluded.block_hash,
          head=excluded.head,finalized_block=excluded.finalized_block,observed_at=excluded.observed_at,chain_time=excluded.chain_time`)
          .run(chainId, 'market', Number(last), tip.hash, Number(head), finalized === null ? null : Number(finalized), now(), Number(tip.timestamp));
      });
    }
    if (start > safe) this.db.prepare('UPDATE checkpoints SET head=?,finalized_block=?,observed_at=?,chain_time=? WHERE chain_id=? AND stream=?')
      .run(Number(head), finalized === null ? null : Number(finalized), now(), Number(stableBlock.timestamp), chainId, 'market');
  }

  private async project(receipt: TransactionReceipt, batchBounties: Map<string, Opening>) {
    const { chainId, token, treasury, factory } = this.cfg;
    const block = Number(receipt.blockNumber);
    const hash = receipt.transactionHash;
    const changes: (() => void)[] = [];
    const transfers = events<Transfer>(receipt, tokenAbi, 'Transfer').filter(event => same(event.address, token));
    const transfer = (from: Address, to: Address, value: bigint) => {
      const matches = transfers.filter(event => same(event.args.from, from) && same(event.args.to, to) && event.args.value === value);
      return matches.length === 1 ? matches[0] : null;
    };
    const governance = this.cfg.mode === 'governed' ? governanceEvents(receipt, treasury) : [];
    const writeEvent = (emitter: Address, logIndex: number, name: string, payload: unknown) => this.db
      .prepare('INSERT OR IGNORE INTO chain_events VALUES(?,?,?,?,?,?,?,?)')
      .run(chainId, receipt.blockHash, hash, logIndex, block, lower(emitter), name, serialize(payload));

    for (const event of governance) {
      const state = { 1: 'pending', 4: 'cancelled', 5: 'completed', 6: 'failed' }[event.args.status];
      if (!state) continue;
      changes.push(() => {
        writeEvent(event.address, event.logIndex, 'Governance' + state, event.args);
        this.db.prepare(`UPDATE governance_operations SET outcome=?,outcome_tx=?,outcome_actor=?,outcome_block=?
          WHERE chain_id=? AND account=? AND operation_id=?`)
          .run(state, hash, lower(receipt.from), block, chainId, lower(treasury), event.args.txId.toString());
      });
    }

    for (const event of events<Opening>(receipt, factoryAbi, 'BountyCreated')) {
      const item = event.args;
      const funding = transfer(treasury, item.escrow, item.reward);
      if (!same(event.address, factory) || !same(item.token, token) || !funding) continue;
      const mapped = await this.client.readContract({ address: factory, abi: factoryAbi, functionName: 'childOf',
        args: [item.draftId], blockNumber: receipt.blockNumber }) as Address;
      if (!same(mapped, item.escrow)) continue;
      let operationId: string | null = null;
      if (this.cfg.mode === 'governed') {
        if (!this.cfg.reviewer || !receipt.to || !same(receipt.to, treasury) || !same(receipt.from, this.cfg.reviewer)) continue;
        const completed = governance.filter(log => log.args.status === 5 && same(log.args.target, factory));
        for (const log of completed) {
          const id = log.args.txId.toString();
          const saved = this.db.prepare(`SELECT g.operation_id,g.draft_id,g.approval_ready,g.requester,g.request_tx,d.calldata
            FROM governance_operations g JOIN drafts d ON d.chain_id=g.chain_id AND d.draft_id=g.draft_id
            WHERE g.chain_id=? AND g.account=? AND g.operation_id=?`)
            .get(chainId, lower(treasury), id) as GovRow | undefined;
          if (!saved || !saved.approval_ready || saved.draft_id !== item.draftId) continue;
          const requestReceipt = await this.client.getTransactionReceipt({ hash: saved.request_tx });
          const requestBlock = await this.client.getBlock({ blockNumber: requestReceipt.blockNumber });
          if (requestReceipt.status !== 'success' || !same(requestBlock.hash, requestReceipt.blockHash)) continue;
          const record = await operation(this.client, treasury, log.args.txId, this.cfg.reviewer, receipt.blockNumber);
          if (record.status !== 5) continue;
          assertOperation(record, saved.requester, factory, saved.calldata);
          operationId = id;
          break;
        }
        if (!operationId) continue;
      }
      const escrow = lower(item.escrow);
      batchBounties.set(escrow, item);
      const reviewedOperation = operationId;
      changes.push(() => {
        this.db.prepare('INSERT OR IGNORE INTO bounties VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(chainId, escrow, item.draftId, item.rulesHash, lower(item.creator), lower(token), lower(treasury),
            item.reward.toString(), item.submitUntil.toString(), item.finalizeUntil.toString(), hash, block, reviewedOperation);
        if (reviewedOperation) this.db.prepare('UPDATE governance_operations SET child=?,amount=? WHERE chain_id=? AND account=? AND operation_id=?')
          .run(escrow, item.reward.toString(), chainId, lower(treasury), reviewedOperation);
        writeEvent(event.address, event.logIndex, 'BountyCreated', item);
        writeEvent(funding.address, funding.logIndex, 'Transfer', funding.args);
        feed(this.db, chainId, 'open:' + escrow, 'chain', 'BOUNTY_OPEN', escrow, { txHash: hash, block, blockHash: receipt.blockHash, reward: item.reward });
      });
    }

    const bountyReward = (escrow: Address) => {
      const item = batchBounties.get(escrow);
      if (item) return item.reward.toString();
      return this.db.prepare('SELECT reward FROM bounties WHERE chain_id=? AND escrow=?').get(chainId, escrow)?.reward;
    };
    for (const event of events<Entry>(receipt, escrowAbi, 'EntryRegistered')) {
      const escrow = lower(event.address);
      if (!bountyReward(escrow)) continue;
      const e = event.args;
      changes.push(() => {
        this.db.prepare('INSERT OR IGNORE INTO entry_revisions VALUES(?,?,?,?,?,?,?,?,?,?)')
          .run(chainId, escrow, lower(e.wallet), e.revision.toString(), e.identityHash, e.sourceHash,
            hash, block, receipt.transactionIndex, event.logIndex);
        writeEvent(event.address, event.logIndex, 'EntryRegistered', e);
        feed(this.db, chainId, 'entry:' + escrow + ':' + lower(e.wallet) + ':' + e.revision, 'chain', 'ENTRY_REGISTERED',
          escrow, { ...e, txHash: hash, block, blockHash: receipt.blockHash });
      });
    }
    for (const event of events<Prize | Refund>(receipt, escrowAbi, 'PrizePaid').concat(events<Refund>(receipt, escrowAbi, 'Refunded'))) {
      const escrow = lower(event.address);
      const item = event.args;
      const prize = 'winner' in item ? item : null;
      const recipient = lower(prize ? prize.winner : (item as Refund).treasury);
      const payment = transfer(escrow, recipient, item.amount);
      if (item.amount.toString() !== bountyReward(escrow) || (!prize && recipient !== lower(treasury)) || !payment) continue;
      const state = await this.client.readContract({ address: escrow, abi: escrowAbi, functionName: 'state', blockNumber: receipt.blockNumber });
      if (state !== (prize ? 1 : 2)) continue;
      if (prize) {
        const entry = await this.client.readContract({ address: escrow, abi: escrowAbi, functionName: 'entries',
          args: [recipient], blockNumber: receipt.blockNumber }) as [bigint, Hex, Hex];
        if (entry[0] !== prize.revision || !same(entry[1], prize.sourceHash)) continue;
      }
      changes.push(() => {
        const kind = prize ? 'paid' : 'refunded';
        this.db.prepare('INSERT OR IGNORE INTO settlements VALUES(?,?,?,?,?,?,?,?,?,?,?)')
          .run(chainId, escrow, kind, recipient, item.amount.toString(), prize?.revision.toString() ?? null,
            prize?.sourceHash ?? null, prize?.reportHash ?? null, hash, block, event.logIndex);
        writeEvent(event.address, event.logIndex, prize ? 'PrizePaid' : 'Refunded', item);
        writeEvent(payment.address, payment.logIndex, 'Transfer', payment.args);
        feed(this.db, chainId, 'settlement:' + escrow, 'chain', prize ? 'PRIZE_PAID' : 'TREASURY_REFUNDED',
          escrow, { recipient, amount: item.amount, txHash: hash, block, blockHash: receipt.blockHash });
      });
    }
    return changes;
  }
}

function assertCanonicalReceipt(receipt: TransactionReceipt, expectedBlockHash: Hex) {
  if (receipt.status !== 'success' || !same(receipt.blockHash, expectedBlockHash)) throw new Error('Receipt changed while indexing');
}
