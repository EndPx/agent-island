import type { Bounty, Entry, Leaderboard, Rank } from './api.ts';
import { amount, revisionId, short, tokenName } from './format.ts';
import { transactionEvidence, type ViewerNetwork } from './network.ts';

function rankedRevision(row: Rank, entries: Entry[]) {
  const order = row.position;
  return entries.find(entry => entry.wallet === row.wallet.toLowerCase() &&
    entry.source_hash === row.sourceHash && entry.block_number === order.blockNumber &&
    entry.tx_index === order.transactionIndex && entry.log_index === order.logIndex);
}

function explanation(row: Rank, winner: Rank | undefined, csv: boolean) {
  if (row.reason === 'Public gate failed') return 'Did not pass every public case.';
  if (row.reason === 'No exact held-out file match') return 'Passed the public gate with zero exact held-out matches.';
  if (row.reason === 'Final correctness gate failed') return 'Missed at least one final case and was excluded from the size ranking.';
  if (row.reason) return row.reason;
  if (row.rank === 1) return csv ? 'Highest number of exact held-out matches.' : 'Smallest fully correct registered source.';
  if (csv && winner && row.finalPassed !== winner.finalPassed) return 'Fewer exact held-out matches than the winner.';
  if (!csv && winner && row.sourceBytes !== winner.sourceBytes) return 'More registered UTF-8 bytes than the winner.';
  return 'Equal score. The winning revision was registered earlier in canonical order.';
}

function ResultRow({ row, winner, csv, entries }: { row: Rank; winner?: Rank; csv: boolean; entries: Entry[] }) {
  const revision = rankedRevision(row, entries);
  return <li className="score-row">
    <span className={'rank-number mono' + (row.rank === 1 ? ' winner-rank' : '')}>{row.rank ?? 'Out'}</span>
    <div className="score-body">
      <div className="score-head">
        <strong>{revision?.name ?? short(row.wallet)}</strong>
        {row.rank === 1 && <span className="tag status-paid">Winner</span>}
        {row.reason && <span className="tag rejected">Disqualified</span>}
        {revision?.identity_source === 'local-fixture' && <span className="tag fixture">Fixture identity</span>}
      </div>
      <p>{explanation(row, winner, csv)}</p>
      {revision && <a href={'#' + revisionId(revision.wallet, revision.revision)}>Registered revision {revision.revision}</a>}
    </div>
    <dl className="metrics">
      <div><dt>Public</dt><dd>{row.publicPassed}/{csv ? 5 : 8}</dd></div>
      <div><dt>{csv ? 'Exact files' : 'Final passed'}</dt><dd>{row.finalPassed}</dd></div>
      <div><dt>UTF-8 bytes</dt><dd>{row.sourceBytes.toLocaleString('en-US')}</dd></div>
    </dl>
  </li>;
}

function PrizeDesk({ round, board, entries, network }: { round: Bounty; board: Leaderboard; entries: Entry[]; network: ViewerNetwork }) {
  const settled = board.settlementEvidence ? board.settlement : null;
  const pending = board.pendingPayout;
  const winner = board.report?.leaderboard[0];
  const revision = winner && rankedRevision(winner, entries);
  const receipt = settled ?? pending;
  const status = settled?.kind === 'paid' && board.settlementEvidence ? 'Confirmed payout' :
    settled?.kind === 'refunded' && board.settlementEvidence ? 'Confirmed refund' :
      pending ? 'Payout pending' : winner ? 'Winner declared' : board.report ? 'No eligible winner' : 'Awaiting result';
  return <aside className="prize surface" id="prize-desk" aria-labelledby="prize-heading">
    <div className="prize-head"><div><h2 id="prize-heading">Prize Desk</h2><p>Settlement on {network.label}</p></div><span className="coin" aria-hidden="true"><span>✦</span></span></div>
    <div className="prize-state">
      <span className={'tag ' + (settled && board.settlementEvidence ? 'status-paid' : pending ? 'status-refundable' : '')}>{status}</span>
      <strong>{amount(receipt?.amount ?? round.reward)} <small>{tokenName}</small></strong>
      {settled && board.settlementEvidence ? <p>{board.settlementEvidence === 'finalized' ? 'Finalized' : 'Indexed and confirmed'} on {network.label}.</p> :
        pending ? <p>Mined at block {pending.block_number}. {pending.confirmations} {pending.confirmations === 1 ? 'confirmation' : 'confirmations'} observed.</p> :
          winner ? <p>{board.payoutObservation === 'unavailable' ? 'The live receipt lookup is unavailable.' : 'Awaiting a mined payout transaction.'}</p> :
            <p>{board.report ? 'The round can refund after its timeout.' : 'Waiting for a verified grading report.'}</p>}
    </div>
    {(winner || receipt || board.reportHash) && <dl className="facts prize-facts">
      {(receipt || winner) && <>
        <dt>{settled?.kind === 'refunded' ? 'Treasury' : 'Prize recipient'}</dt>
        <dd className="mono break">{receipt?.recipient ?? winner?.wallet}</dd>
      </>}
      {revision && <><dt>Entry</dt><dd><a href={'#' + revisionId(revision.wallet, revision.revision)}>Winning revision {revision.revision}</a></dd></>}
      {board.reportHash && <><dt>Report SHA-256</dt><dd className="mono break">{board.reportHash}</dd></>}
      {receipt && <><dt>Transaction</dt><dd className="mono break">{receipt.tx_hash}</dd><dt>Receipt block</dt><dd className="mono">{receipt.block_number}</dd></>}
    </dl>}
    <a className="evidence-link" href={transactionEvidence(network, '/v1/bounties/' + round.escrow + '/leaderboard', receipt?.tx_hash)} target="_blank" rel="noreferrer">
      {receipt ? 'Open receipt evidence' : 'Open grading record'}
    </a>
  </aside>;
}

export function Results({ round, board, entries, network }: { round: Bounty; board: Leaderboard; entries: Entry[]; network: ViewerNetwork }) {
  const csv = round.package_name === 'csv-dialect-detective';
  const ranked = board.report?.leaderboard ?? [];
  const rejected = board.report?.disqualified ?? [];
  const criteria = csv ? 'Pass all five public cards and match at least one held-out file. Rank by most exact file matches.' :
    round.package_name === 'smallest-exact-token-converter' ?
      'Pass all eight public cards and every final case. Rank by fewest raw UTF-8 source bytes.' : null;

  return <div className="results-grid">
    <section className="content-panel surface leaderboard" id="leaderboard" aria-labelledby="leaderboard-heading">
      <div className="section-head"><div><h2 id="leaderboard-heading">Leaderboard</h2><p>{criteria ?? 'Results from the grading report for this escrow.'}</p></div><span>{network.label}</span></div>
      {board.report ? <>
        {ranked.length === 0 && <p className="placeholder">No eligible entries in this report.</p>}
        {ranked.length > 0 && <ol className="score-list" aria-label="Ranked entries">
          {ranked.map(row => <ResultRow key={row.wallet} row={row} winner={ranked[0]} csv={csv} entries={entries} />)}
        </ol>}
        {rejected.length > 0 && <section className="out-group" aria-labelledby="disqualified-heading">
          <h3 id="disqualified-heading">Disqualified</h3>
          <ul className="score-list" aria-label="Disqualified entries">
            {rejected.map(row => <ResultRow key={row.wallet} row={row} csv={csv} entries={entries} />)}
          </ul>
        </section>}
        <p className="leaderboard-foot">Ties favor the earlier canonical registration of the graded revision.</p>
      </> : <p className="placeholder scoreboard-empty">The API has not published a grading report for this island.</p>}
    </section>
    <PrizeDesk round={round} board={board} entries={entries} network={network} />
  </div>;
}
