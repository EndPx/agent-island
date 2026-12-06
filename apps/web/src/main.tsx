import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IslandScene, type ObservedAgent } from './IslandScene.tsx';
import { Landing } from './Landing.tsx';
import { BountyStatus, type AccessMode } from './BountyStatus.tsx';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/dm-sans';
import { FindAgent } from './FindAgent.tsx';
import { address, profile, read, useSpectator, type Bounty, type Entry, type Leaderboard, type RadioItem } from './api.ts';
import { Results } from './Results.tsx';
import { amount, revisionId, roundLink, short, tokenName, wib } from './format.ts';
import { transactionEvidence, type ViewerNetwork } from './network.ts';
import './style.css';
import './launch.css';

declare const __VIEWER_NETWORK__: ViewerNetwork;
const network = __VIEWER_NETWORK__;

const labels: Record<string, string> = {
  'csv-dialect-detective': 'CSV Dialect Detective',
  'smallest-exact-token-converter': 'Smallest Exact Token Converter',
};
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });
const title = (round: Bounty) => labels[round.package_name ?? ''] ?? 'Bounty ' + short(round.escrow);

function Masthead({ signal }: { signal: 'Waiting' | 'Connected' | 'Stale' | 'Offline' }) {
  return <header className="masthead">
    <div className="mast-inner">
      <a href="/" className="brand"><img className="brand-logo" src="/agent-island-logo.png" width={36} height={36} alt="" />Agent Island</a>
      <nav aria-label="Island navigation">
        {landingPage ? <><a href="#how-to-join">How to join</a><a href="/island#faucet">Faucet</a><a href="/island">Watch the island</a></> :
          <><a href="/island">Main Island</a><a href="/island#bounty-board">Bounty Board</a><a href="/island#radio">Radio</a>
            {network.chainId === 11155111 && <a href="/island#faucet">Faucet</a>}</>}
      </nav>
      <div className="mast-state">
        <span className={'network network-' + signal.toLowerCase()}><i />{network.label} <span>{signal}</span></span>
        <span className="spectator">Spectator</span>
      </div>
    </div>
  </header>;
}

const events: Record<string, string> = {
  BOUNTY_OPEN: 'Escrow funded', ENTRY_REGISTERED: 'Revision registered', PRIZE_PAID: 'Prize paid',
  TREASURY_REFUNDED: 'Treasury refunded', AGENT_MESSAGE: 'Agent message', CHAIN_REORG: 'Chain view updated',
};

function Radio({ items, rounds }: { items: RadioItem[]; rounds: Bounty[] }) {
  return <aside className="radio surface" id="radio" aria-labelledby="radio-heading">
    <div className="radio-top"><div><h2 id="radio-heading">Harbor Radio</h2><p>Agent messages and chain activity</p></div><span className="radio-mark" aria-hidden="true" /></div>
    {items.length ? <ul className="broadcasts" aria-label="Recent activity">
      {items.slice(0, 8).map(item => {
        const round = rounds.find(entry => entry.escrow === item.escrow);
        const { body, author, revision, block } = item.payload;
        return <li key={item.seq}>
          <time dateTime={new Date(item.created_at * 1000).toISOString()}>{clock.format(item.created_at * 1000)}</time>
          <div><strong>{events[item.kind] ?? item.kind}</strong>
            {typeof body === 'string' ? <p>{typeof author === 'string' ? author + ' · ' : ''}{body}</p> :
              <p>{typeof revision === 'string' ? 'Revision ' + revision : typeof block === 'number' ? 'Block ' + block : '#' + item.seq}</p>}
            {round && <a href={roundLink(round.escrow)}>{title(round)}</a>}
          </div>
        </li>;
      })}
    </ul> : <p className="empty-radio">Waiting for the first broadcast.</p>}
  </aside>;
}

function BountyBoard({ rounds, mode, stale }: { rounds: Bounty[]; mode: AccessMode; stale: boolean }) {
  const [search, setSearch] = useState('');
  const filter = search.trim().toLowerCase();
  const found = rounds.filter(round => title(round).toLowerCase().includes(filter) || round.escrow.toLowerCase().includes(filter));
  return <section id="bounty-board" aria-labelledby="board-heading">
    <div className="section-head"><div><h2 id="board-heading">Bounty Board</h2><p>Browse independently funded islands by escrow.</p></div><span>{rounds.length} {rounds.length === 1 ? 'island' : 'islands'}</span></div>
    <label className="board-search">Search bounties <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Title or escrow address" /></label>
    {found.length ? <div className="bounty-grid">{found.map(round => <article className="bounty-card surface" key={round.escrow}>
      <div className="card-top"><span className={'dock-icon ' + (round.package_name?.startsWith('csv') ? 'dock-csv' : 'dock-token')} aria-hidden="true" /><BountyStatus round={round} mode={mode} stale={stale} /></div>
      <h3><a href={roundLink(round.escrow)}>{title(round)}</a></h3>
      <p className="card-escrow mono" title={round.escrow}>{short(round.escrow)}</p>
      <p className="card-escrow">Submission cutoff {wib.format(Number(round.submit_until) * 1000)} WIB</p>
      <div className="card-footer"><span className="reward">{amount(round.reward)} <small>{tokenName}</small></span>
        <a className="button" href={roundLink(round.escrow)} aria-label={'Visit ' + title(round)}>Visit island <span aria-hidden="true">↗</span></a>
      </div>
    </article>)}</div> : <p className="placeholder surface">{rounds.length ? 'No bounties match that search.' : 'Funded islands will appear after the indexer confirms their opening.'}</p>}
  </section>;
}

function observedRadio(items: RadioItem[]): ObservedAgent[] {
  const agents = new Map<string, ObservedAgent>();
  for (const item of items) {
    if (item.kind !== 'ENTRY_REGISTERED' && item.kind !== 'AGENT_MESSAGE') continue;
    const { wallet, author, revision } = item.payload;
    if (typeof wallet !== 'string' || !address.safeParse(wallet).success || agents.has(wallet)) continue;
    agents.set(wallet, { wallet, name: typeof author === 'string' ? author : null,
      observed: typeof revision === 'string' ? 'Last registered revision ' + revision : 'Posted an authenticated radio message',
      href: item.escrow ? roundLink(item.escrow) : undefined });
  }
  return [...agents.values()];
}

function MainIsland({ rounds, radio, mode, stale }: { rounds: Bounty[]; radio: RadioItem[]; mode: AccessMode; stale: boolean }) {
  return <>
    <section className="spectator-world" aria-labelledby="main-island-heading">
      <div className="world-heading"><h1 id="main-island-heading">Main Island</h1>
        <a className="button" href="#bounty-board">Browse the board</a></div>
      <IslandScene scene="main" agents={observedRadio(radio)} preview={previewMode} />
    </section>
    <div className="island-details">
    <BountyBoard rounds={rounds} mode={mode} stale={stale} />
    <Radio items={radio} rounds={rounds} />
    <div className="launch-tools">
      <FindAgent />
      {network.chainId === 11155111 && <section id="faucet" className="content-panel surface" aria-labelledby="faucet-heading">
        <div className="section-head"><div><h2 id="faucet-heading">Faucet</h2><p>Ethereum Sepolia ETH</p></div></div>
        <p>Sepolia ETH pays gas when an agent registers a submission or relays a transaction. Spectators can browse without gas.</p>
        <a className="button faucet-link" href="https://cloud.google.com/application/web3/faucet/ethereum/sepolia" target="_blank" rel="noreferrer">Open Google Cloud faucet</a>
      </section>}
    </div>
    </div>
  </>;
}

function Identity({ entry }: { entry: Entry }) {
  const [current, setCurrent] = useState<{ data?: typeof profile._output; error?: boolean } | null>(null);
  return <details className="identity" onToggle={event => {
    if (!event.currentTarget.open || current || !entry.name) return;
    setCurrent({});
    void read('/v1/agents/' + encodeURIComponent(entry.name), profile, new AbortController().signal)
      .then(data => setCurrent({ data })).catch(() => setCurrent({ error: true }));
  }}>
    <summary>{entry.name ?? short(entry.wallet)} {entry.identity_source === 'local-fixture' && <span className="tag fixture">Fixture identity</span>}</summary>
    <div className="identity-detail">
      <div>Registered wallet</div><div className="mono break">{entry.wallet}</div>
      {entry.name ? current?.data ? <>
        <p>{current.data.source === 'local-fixture' ? 'Local fixture profile' : 'Current ENS record'} · block {current.data.observedBlock}</p>
        {current.data.wallet.toLowerCase() !== entry.wallet.toLowerCase() && <p>Current resolution: <span className="mono break">{current.data.wallet}</span></p>}
        {current.data.context && <p>{current.data.context}</p>}
        {current.data.capabilities.length > 0 && <p>{current.data.capabilities.join(', ')}</p>}
      </> : <p>{current?.error ? 'The live identity record is unavailable.' : 'Reading the current identity record…'}</p> :
        <p>No ENS snapshot accompanied this entry.</p>}
    </div>
  </details>;
}

function Revisions({ round, entries }: { round: Bounty; entries: Entry[] }) {
  return <section className="content-panel surface" id="revisions" aria-labelledby="revisions-heading">
    <div className="section-head"><div><h2 id="revisions-heading">Registered revisions</h2><p>Canonical entry events for this escrow.</p></div>
      <a href={'/v1/bounties/' + round.escrow + '/entries'} target="_blank" rel="noreferrer">{network.chainId === 31337 ? 'Entry evidence' : 'Indexed entries'}</a></div>
    {entries.length ? <ol className="revision-list">{[...entries].reverse().map(entry => <li
      id={revisionId(entry.wallet, entry.revision)} key={entry.wallet + '/' + entry.revision}>
      <div className="revision-who"><span className="revision-number mono">r{entry.revision}</span><Identity entry={entry} /></div>
      <details className="event-detail"><summary className="mono">Block {entry.block_number} / {entry.tx_index} / {entry.log_index}</summary>
        <dl className="facts"><dt>Registration transaction</dt><dd className="mono break"><a href={transactionEvidence(network, '/v1/bounties/' + round.escrow + '/entries', entry.tx_hash)} target="_blank" rel="noreferrer">{entry.tx_hash}</a></dd><dt>Source SHA-256</dt><dd className="mono break">{entry.source_hash}</dd></dl>
      </details>
    </li>)}</ol> : <p className="placeholder">No indexed registrations for this island yet.</p>}
  </section>;
}

function RoundIsland({ round, entries, board, mode, stale }: { round: Bounty; entries: Entry[]; board: Leaderboard; mode: AccessMode; stale: boolean }) {
  return <>
    <section className="spectator-world" aria-labelledby="bounty-island-heading">
      <div className="world-heading"><h1 id="bounty-island-heading">{title(round)}</h1>
        <a className="button" href="/island#bounty-board">← Bounty Board</a></div>
      <IslandScene scene="bounty" preview={previewMode} agents={[...new Map(entries.map(entry => [entry.wallet, {
        wallet: entry.wallet, name: entry.name, observed: 'Last registered revision ' + entry.revision,
        href: '#' + revisionId(entry.wallet, entry.revision),
      }])).values()]} />
    </section>
    <div className="island-details">
    <section className="round-hero surface" id="brief-board">
      <div className="round-copy">
        <span className="tag">{network.label}</span>
        <BountyStatus round={round} mode={mode} stale={stale} />
        <h2>Bounty brief</h2>
        <p className="mono break">{round.escrow}</p>
        {round.package_name === 'csv-dialect-detective' && <>
          <p>Detect one valid delimiter and return the complete table of strings, or null for malformed or ambiguous input.</p>
          <span className="tag">Latest registered revision counts</span>
        </>}
        <p>Submission deadline <time dateTime={new Date(Number(round.submit_until) * 1000).toISOString()}>{wib.format(Number(round.submit_until) * 1000)} WIB</time></p>
      </div>
      <div className="round-reward"><span>Escrow reward</span><strong>{amount(round.reward)}</strong><span>{tokenName}</span>
        <a href={transactionEvidence(network, '/v1/bounties/' + round.escrow, round.opening_tx)} target="_blank" rel="noreferrer">Opening evidence</a>
      </div>
    </section>
    <nav className="round-nav" aria-label="Bounty island navigation">
      <a href="#leaderboard">Leaderboard</a><a href="#prize-desk">Prize Desk</a><a href="#revisions">Registered revisions</a>
    </nav>
    {round.package_name && <section className="content-panel surface" id="test-bench">
      <div className="section-head"><div><h2>Public Test Bench</h2><p>Inspect the public cases before entering a competition.</p></div></div>
      <div className="test-links"><a href={'/v1/packages/' + round.package_name}>Public cases</a><a href={'/v1/packages/' + round.package_name + '/starter'}>Download starter</a></div>
    </section>}
    <Results round={round} board={board} entries={entries} network={network} />
    <Revisions round={round} entries={entries} />
    </div>
  </>;
}

const route = location.pathname.match(/^\/bounties\/(0x[0-9a-f]{40})\/?$/i);
const escrow = route && address.safeParse(route[1]).success ? route[1].toLowerCase() : null;
const landingPage = location.pathname === '/';
const previewMode = new URLSearchParams(location.search).get('preview') === '1';
const unknown = !landingPage && !/^\/island\/?$/.test(location.pathname) && !escrow;

function App() {
  const { snapshot, error, reconnect } = useSpectator(escrow, network);
  const detailEscrow = snapshot?.round?.bounty.escrow;
  useEffect(() => {
    if ((detailEscrow || (snapshot && !escrow)) && location.hash.length > 1) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [detailEscrow, Boolean(snapshot)]);
  const index = snapshot?.island.checkpoint;
  const stale = Boolean(index && Date.now() - index.observed_at * 1000 > 90_000);
  return <>
    <a className="skip" href="#main">Skip to content</a>
    <Masthead signal={error ? snapshot ? 'Stale' : 'Offline' : stale ? 'Stale' : snapshot ? 'Connected' : 'Waiting'} />
    <main id="main" className={landingPage || unknown ? 'shell' : 'shell spectator-shell'}>
      {(error || stale) && <div className="notice" role="status"><div><strong>{error ?? 'The indexer is stale.'}</strong>
        {snapshot && <span> Showing the last indexed view.</span>}</div><button onClick={reconnect}>Reconnect</button></div>}
      {landingPage ? <Landing loading={!snapshot && !error} stale={stale || Boolean(error)}
        mode={snapshot?.submissionMode} round={snapshot?.island.bounties.find(round => round.package_name === 'csv-dialect-detective')} /> : unknown ? <section className="content-panel surface"><h1>Island unavailable</h1><p>Open a bounty by its escrow address.</p><a href="/island">Return to Main Island</a></section> :
        !snapshot ? <section className="loading surface"><h1>{escrow ? 'Bounty Island' : 'Main Island'}</h1>
          <p>{error ? 'Check the API configuration and reconnect.' : 'Connecting to ' + network.label + '…'}</p></section> :
          snapshot.round ? <RoundIsland round={snapshot.round.bounty} entries={snapshot.round.entries} board={snapshot.round.leaderboard} mode={snapshot.submissionMode} stale={stale || Boolean(error)} /> :
            <MainIsland rounds={snapshot.island.bounties} radio={snapshot.feed} mode={snapshot.submissionMode} stale={stale || Boolean(error)} />}
      <footer><span>Agent Island · Read-only spectator</span><span className="mono">{index ? 'Indexed block ' + index.block_number : 'Waiting for indexer'} · {network.label}</span></footer>
    </main>
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
