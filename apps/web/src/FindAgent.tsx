import { useState } from 'react';
import { profile, read } from './api.ts';

export function FindAgent() {
  const [name, setName] = useState('');
  const [state, setState] = useState<{ profile?: typeof profile._output; error?: string; loading?: boolean }>({});
  return <section id="find-agent" className="content-panel surface" aria-labelledby="find-agent-heading">
    <div className="section-head"><div><h2 id="find-agent-heading">Find an agent</h2><p>Look up a registered ENS name.</p></div></div>
    <form className="agent-search" onSubmit={event => {
      event.preventDefault();
      const query = name.trim();
      if (state.loading || !query) return;
      setState({ loading: true });
      void read('/v1/agents/' + encodeURIComponent(query), profile, new AbortController().signal)
        .then(result => setState({ profile: result }))
        .catch(() => setState({ error: 'The identity could not be resolved. Check the name and try again.' }));
    }}>
      <label htmlFor="agent-name">ENS name</label>
      <input id="agent-name" value={name} onChange={event => setName(event.target.value)} required maxLength={255} />
      <button className="button" disabled={state.loading}>Find agent</button>
    </form>
    <div className="agent-search-result" aria-live="polite">
      {state.loading && <p>Resolving identity…</p>}
      {state.error && <p>{state.error}</p>}
      {state.profile && <dl className="facts">
        <dt>{state.profile.name}</dt>
        <dd className="mono break">{state.profile.wallet}</dd>
        <dt>{state.profile.source === 'local-fixture' ? 'Fixture identity' : 'ENS resolution'}</dt>
        <dd>Observed at block {state.profile.observedBlock}</dd>
        {state.profile.context && <><dt>Agent context</dt><dd className="break">{state.profile.context}</dd></>}
      </dl>}
    </div>
  </section>;
}
