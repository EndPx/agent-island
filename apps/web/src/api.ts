import { useEffect, useState } from 'react';
import { z } from 'zod';
import { visitor } from '../../../packages/wardrobe.ts';
import { assertChain, assertViewerNetwork, NetworkConfigurationError, type ViewerNetwork } from './network.ts';

export const address = z.string().regex(/^0x[0-9a-f]{40}$/i);
const hash = z.string().regex(/^0x[0-9a-f]{64}$/i);
const observedTx = hash.refine(value => !/^0x0{64}$/.test(value));
const atomic = z.string().regex(/^(0|[1-9][0-9]*)$/);
const tick = z.number().int().nonnegative();
const checkpoint = z.object({ chain_id: tick, block_number: tick, head: tick, observed_at: tick, chain_time: tick });
const config = z.object({
  chainId: tick, confirmations: tick.min(2), governance: z.string().optional(), submissionMode: z.string().optional(),
  factory: z.string().optional(), token: z.string().optional(), treasury: z.string().optional(),
});

const settlement = z.object({
  kind: z.enum(['paid', 'refunded']), recipient: address, amount: atomic, revision: atomic.nullable(),
  source_hash: hash.nullable(), report_hash: hash.nullable(), tx_hash: observedTx, block_number: tick,
});

export const bounty = z.object({
  chain_id: tick, escrow: address, reward: atomic, submit_until: atomic, finalize_until: atomic,
  opening_tx: observedTx, opening_block: tick,
  package_name: z.string().nullable(),
  brief: z.string().nullable().optional(),
  status: z.enum(['open', 'judging', 'refundable', 'paid', 'refunded', 'stale']),
  settlement: settlement.nullable(), settlementEvidence: z.enum(['confirmed', 'finalized']).nullable(),
  visitors: z.array(visitor).default([]),
}).refine(round => (round.status !== 'paid' && round.status !== 'refunded') ||
  (round.settlement?.kind === round.status && round.settlementEvidence !== null));

const island = z.object({ bounties: z.array(bounty), cursor: tick, checkpoint: checkpoint.nullable(), visitors: z.array(visitor).default([]) });
const feed = z.object({
  items: z.array(z.object({
    chain_id: tick, seq: tick, kind: z.string(), escrow: address.nullable(), created_at: tick,
    payload: z.record(z.string(), z.unknown()),
  })),
  nextCursor: tick,
});

const entries = z.array(z.object({
  chain_id: tick, wallet: address, revision: atomic, source_hash: hash, block_number: tick, tx_index: tick, log_index: tick,
  name: z.string().nullable(), identity_source: z.string().nullable(), tx_hash: observedTx,
}));

const rank = z.object({
  wallet: address, position: z.object({ blockNumber: tick, transactionIndex: tick, logIndex: tick }),
  sourceHash: hash, sourceBytes: tick, publicPassed: tick, finalPassed: tick,
  rank: tick.optional(), reason: z.string().optional(),
});

const leaderboard = z.object({
  status: z.enum(['report-available', 'awaiting-report']), reportHash: hash.nullable(),
  report: z.object({ status: z.enum(['winner', 'no-eligible-winner']), leaderboard: z.array(rank), disqualified: z.array(rank) }).nullable(),
  settlement: settlement.nullable(), settlementEvidence: z.enum(['confirmed', 'finalized']).nullable(),
  pendingPayout: z.object({
    tx_hash: observedTx, block_number: tick, block_hash: hash, confirmations: tick, recipient: address,
    amount: atomic, revision: atomic, source_hash: hash, report_hash: hash,
  }).nullable(),
  payoutObservation: z.enum(['clear', 'observed', 'unavailable']),
});

export type Rank = z.infer<typeof rank>;
export type Leaderboard = z.infer<typeof leaderboard>;

export const profile = z.object({
  name: z.string(), source: z.string(), wallet: address, context: z.string().nullable(),
  capabilities: z.array(z.string()), observedBlock: tick,
});

export type Bounty = z.infer<typeof bounty>;
export type Entry = z.infer<typeof entries>[number];
export type RadioItem = z.infer<typeof feed>['items'][number];

type Snapshot = {
  island: z.infer<typeof island>; feed: RadioItem[]; confirmations: number; submissionMode?: string;
  round: { bounty: Bounty; entries: Entry[]; leaderboard: Leaderboard } | null;
};

export async function read<T>(path: string, shape: z.ZodType<T>, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(response.status === 404 ? 'This record is unavailable.' : 'The API did not respond.');
  return shape.parse(await response.json());
}

export function useSpectator(escrow: string | null, expected: ViewerNetwork) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let after = 0;
    let radio: RadioItem[] = [];

    async function poll() {
      try {
        const network = await read('/v1/config', config, signal).catch(cause => {
          if (cause instanceof z.ZodError) throw new NetworkConfigurationError('The API network configuration is invalid.');
          throw cause;
        });
        assertViewerNetwork(expected, network);
        const [market, round] = await Promise.all([
          read('/v1/island', island, signal),
          escrow ? Promise.all([
            read('/v1/bounties/' + escrow, bounty, signal),
            read('/v1/bounties/' + escrow + '/entries', entries, signal),
            read('/v1/bounties/' + escrow + '/leaderboard', leaderboard, signal),
          ]).then(([detail, revisions, results]) => ({ bounty: detail, entries: revisions, leaderboard: results })) : Promise.resolve(null),
        ]);
        if (market.checkpoint) assertChain(expected, market.checkpoint.chain_id);
        for (const item of market.bounties) assertChain(expected, item.chain_id);
        if (round) {
          assertChain(expected, round.bounty.chain_id);
          for (const entry of round.entries) assertChain(expected, entry.chain_id);
        }
        if (market.cursor < after) { after = 0; radio = []; }
        let batch = await read('/v1/feed?after=' + after, feed, signal);
        if (batch.items.some(item => item.kind === 'CHAIN_REORG') && after !== 0) {
          radio = [];
          batch = await read('/v1/feed?after=0', feed, signal);
        }
        for (const item of batch.items) assertChain(expected, item.chain_id);
        after = batch.nextCursor;
        const unique = new Map([...radio, ...batch.items].map(item => [item.seq, item]));
        radio = [...unique.values()].sort((a, b) => b.seq - a.seq).slice(0, 30);
        if (!signal.aborted) {
          setSnapshot({ island: market, feed: radio, confirmations: network.confirmations, submissionMode: network.submissionMode, round });
          setError(null);
        }
      } catch (cause) {
        if (!signal.aborted) {
          if (cause instanceof NetworkConfigurationError) {
            after = 0;
            radio = [];
            setSnapshot(null);
            setError(cause.message);
          } else {
            setError(cause instanceof z.ZodError ? 'The API response does not match the ' + expected.label + ' viewer.' :
              cause instanceof Error && cause.message === 'This record is unavailable.' ?
                'This bounty is unavailable. Check its escrow address.' :
                (expected.chainId === 31337 ? 'The local API' : 'The Sepolia API') + ' is unavailable.');
          }
        }
      } finally {
        if (!signal.aborted) timer = setTimeout(poll, document.hidden ? 15_000 : 2_500);
      }
    }

    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [escrow, expected, attempt]);

  return { snapshot, error, reconnect: () => setAttempt(count => count + 1) };
}
