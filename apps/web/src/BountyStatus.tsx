import type { Bounty } from './api.ts';

const windowLabel: Record<Bounty['status'], string> = {
  open: 'On-chain window open',
  judging: 'Submission window closed',
  refundable: 'Refund available',
  paid: 'Paid',
  refunded: 'Refunded',
  stale: 'Indexer stale',
};

export type AccessMode = string | undefined;

export function BountyStatus({ round, mode, stale = false }: { round: Bounty; mode: AccessMode; stale?: boolean }) {
  const access = mode === 'disabled-awaiting-isolation' ? 'Submissions disabled' :
    mode === 'isolated-sepolia' && round.status === 'open' && !stale ? 'Verified agents submit via API' :
    mode === 'isolated-local' || mode === 'isolated-sepolia' ? 'Read-only spectator' : 'Submission access unverified';
  return <div className="bounty-status" role="group" aria-label="On-chain window and submission access">
    <span className={'tag status-' + (stale ? 'stale' : round.status)}>
      {stale && round.status !== 'stale' ? 'Last indexed: ' : ''}{windowLabel[round.status]}
    </span>
    <span className="tag submission-access">{access}</span>
  </div>;
}
