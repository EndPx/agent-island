import { useEffect, useState } from 'react';
import { z } from 'zod';

export const address = z.string().regex(/^0x[0-9a-f]{40}$/i);
const hash = z.string().regex(/^0x[0-9a-f]{64}$/i);
const atomic = z.string().regex(/^(0|[1-9][0-9]*)$/);
const tick = z.number().int().nonnegative();
const checkpoint = z.object({ block_number: tick, head: tick, observed_at: tick, chain_time: tick });
const config = z.object({ chainId: z.literal(31337), confirmations: tick });

const settlement = z.object({
  kind: z.enum(['paid', 'refunded']), recipient: address, amount: atomic, revision: atomic.nullable(),
  source_hash: hash.nullable(), report_hash: hash.nullable(), tx_hash: hash, block_number: tick,
});

export const bounty = z.object({
  escrow: address, reward: atomic, submit_until: atomic, finalize_until: atomic,
  opening_tx: hash, opening_block: tick,
  package_name: z.string().nullable(),
  status: z.enum(['open', 'judging', 'refundable', 'paid', 'refunded', 'stale']),
  settlement: settlement.nullable(), settlementEvidence: z.enum(['confirmed', 'finalized']).nullable(),
});

const island = z.object({ bounties: z.array(bounty), cursor: tick, checkpoint: checkpoint.nullable() });
const feed = z.object({
  items: z.array(z.object({
    seq: tick, kind: z.string(), escrow: address.nullable(), created_at: tick,
    payload: z.record(z.string(), z.unknown()),
  })),
  nextCursor: tick,
});

const entries = z.array(z.object({
  wallet: address, revision: atomic, source_hash: hash, block_number: tick, tx_index: tick, log_index: tick,
  name: z.string().nullable(), identity_source: z.string().nullable(), tx_hash: hash,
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
    tx_hash: hash, block_number: tick, block_hash: hash, confirmations: tick, recipient: address,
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
  island: z.infer<typeof island>; feed: RadioItem[]; confirmations: number;
  round: { bounty: Bounty; entries: Entry[]; leaderboard: Leaderboard } | null;
};

export async function read<T>(path: string, shape: z.ZodType<T>, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(response.status === 404 ? 'This record is unavailable.' : 'The local API did not respond.');
  return shape.parse(await response.json());
}

export function useSpectator(escrow: string | null) {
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
        const [network, market, round] = await Promise.all([
          read('/v1/config', config, signal),
          read('/v1/island', island, signal),
          escrow ? Promise.all([
            read('/v1/bounties/' + escrow, bounty, signal),
            read('/v1/bounties/' + escrow + '/entries', entries, signal),
            read('/v1/bounties/' + escrow + '/leaderboard', leaderboard, signal),
          ]).then(([detail, revisions, results]) => ({ bounty: detail, entries: revisions, leaderboard: results })) : Promise.resolve(null),
        ]);
        if (market.cursor < after) { after = 0; radio = []; }
        let batch = await read('/v1/feed?after=' + after, feed, signal);
        if (batch.items.some(item => item.kind === 'CHAIN_REORG') && after !== 0) {
          radio = [];
          batch = await read('/v1/feed?after=0', feed, signal);
        }
        after = batch.nextCursor;
        const unique = new Map([...radio, ...batch.items].map(item => [item.seq, item]));
        radio = [...unique.values()].sort((a, b) => b.seq - a.seq).slice(0, 30);
        if (!signal.aborted) {
          setSnapshot({ island: market, feed: radio, confirmations: network.confirmations, round });
          setError(null);
        }
      } catch (cause) {
        if (!signal.aborted) setError(cause instanceof z.ZodError ?
          'The API response does not match the Local Anvil viewer.' :
          cause instanceof Error && cause.message === 'This record is unavailable.' ?
            'This bounty is unavailable. Check its escrow address.' : 'The local API is unavailable.');
      } finally {
        if (!signal.aborted) timer = setTimeout(poll, document.hidden ? 15_000 : 2_500);
      }
    }

    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [escrow, attempt]);

  return { snapshot, error, reconnect: () => setAttempt(count => count + 1) };
}
