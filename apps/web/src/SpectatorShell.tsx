import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { IslandScene } from './IslandScene.tsx';
import type { Outfit, Visitor } from '../../../packages/wardrobe.ts';
import type { SceneName } from './island-map.ts';

export type IslandPanel = { id: string; title: string; shortcut?: string; content: ReactNode; ready?: boolean };
const slots: Record<keyof Outfit, string> = { body: 'Body', outfit: 'Outfit', hat: 'Hat', accessory: 'Accessory', accent: 'Accent' };

export function SpectatorShell({ scene, locationName, network, signal, preview, agents, panels, notice, reward }: {
  scene: SceneName;
  locationName: string;
  network: string;
  signal: string;
  preview: boolean;
  agents: Visitor[];
  panels: IslandPanel[];
  notice?: ReactNode;
  reward?: ReactNode;
}) {
  const [fragment, setFragment] = useState(() => location.hash.slice(1));
  const viewport = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const panelBody = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const previousPanel = useRef('');
  const activeVisitors = agents.filter(agent => agent.expiresAt > Date.now() / 1000);
  const inspected = activeVisitors.find(agent => fragment === 'agent-' + agent.wallet.toLowerCase());
  const panelId = fragment.startsWith('revision-') ? 'revisions' : fragment;
  const panel = inspected ? {
    id: fragment, title: inspected.name,
    content: <div className="agent-observation">
      <p className="tag">{inspected.source === 'local-fixture' ? 'Preview identity' : 'ENS verified at block ' + inspected.observedBlock}</p>
      <dl className="facts">
        <dt>Wallet</dt><dd className="mono break">{inspected.wallet}</dd>
        {(Object.keys(slots) as (keyof Outfit)[]).map(slot =>
          <div key={slot}><dt>{slots[slot]}</dt><dd>{inspected.appearance[slot]}</dd></div>)}
        <dt>Last seen at the {scene === 'main' ? 'arrival dock' : 'bounty dock'}</dt>
        <dd><time dateTime={new Date(inspected.seenAt * 1000).toISOString()}>{new Date(inspected.seenAt * 1000).toLocaleString('en-GB')}</time></dd>
        <dt>Presence event</dt><dd className="mono break">{inspected.eventId}</dd>
      </dl>
    </div>,
  } : panels.find(item => item.id === panelId);
  const activeId = panel?.id;
  const revisionReady = fragment.startsWith('revision-') && panels.find(item => item.id === 'revisions')?.ready;

  useEffect(() => {
    const readFragment = () => setFragment(location.hash.slice(1));
    addEventListener('hashchange', readFragment);
    return () => removeEventListener('hashchange', readFragment);
  }, []);

  function navigate(id: string, source: HTMLElement) {
    if (!dialog.current?.contains(source)) trigger.current = source;
    if (location.hash !== '#' + id) history.pushState(null, '', '#' + id);
    setFragment(id);
  }

  function closePanel() {
    history.replaceState(null, '', location.pathname + location.search);
    setFragment('');
  }

  function followLandmark(event: MouseEvent<HTMLElement>) {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
    const id = link?.hash.slice(1);
    if (!link || !id || (!id.startsWith('revision-') && !panels.some(item => item.id === id))) return;
    event.preventDefault();
    navigate(id, link);
  }

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (activeId) {
      if (!element.open) element.showModal();
      if (panelBody.current) panelBody.current.scrollTop = 0;
      closeButton.current?.focus({ preventScroll: true });
      if (fragment.startsWith('revision-')) {
        const revision = document.getElementById(fragment);
        revision?.focus({ preventScroll: true });
        revision?.scrollIntoView({ block: 'nearest' });
      }
      previousPanel.current = activeId;
    } else if (element.open) {
      const camera = viewport.current?.querySelector('.pixel-frame');
      const left = camera?.scrollLeft ?? 0;
      const top = camera?.scrollTop ?? 0;
      element.close();
      const target = trigger.current?.isConnected ? trigger.current :
        document.getElementById('shortcut-' + previousPanel.current) ?? document.getElementById('island-location');
      target?.focus({ preventScroll: true });
      camera?.scrollTo(left, top);
      trigger.current = null;
    }
  }, [activeId, fragment, revisionReady]);

  return <main id="main" className="spectator-app" onClick={followLandmark} ref={viewport}>
    <header className="spectator-hud">
      <div className="hud-location">
        <a href="/" className="brand"><img className="brand-logo" src="/agent-island-logo.png" width={28} height={28} alt="" />Agent Island</a>
        <h1 id="island-location" tabIndex={-1}>{locationName}</h1>
      </div>
      <div className="hud-network">
        {scene === 'bounty' && <a href="/island" className="hud-return">← Main Island</a>}
        {!preview && activeVisitors.length > 0 && <button className="hud-return dock-jump" onClick={() => {
          const marker = viewport.current?.querySelector<HTMLButtonElement>('.agent-marker');
          marker?.scrollIntoView({ block: 'center', inline: 'center' });
          marker?.focus({ preventScroll: true });
        }}>Visitors at dock</button>}
        <span className={'network network-' + signal.toLowerCase()}><i aria-hidden="true" />{network} <span>{signal}</span></span>
      </div>
    </header>
    <div className="hud-dock">
      <nav className="landmark-shortcuts" aria-label="Island landmarks">
        {panels.map(item => <a key={item.id} id={'shortcut-' + item.id} href={'#' + item.id} aria-haspopup="dialog">
          {item.shortcut ?? item.title}
        </a>)}
      </nav>
      {reward && <div className="hud-reward">{reward}</div>}
    </div>
    {notice && !activeId && <div className="hud-notice">{notice}</div>}
    <IslandScene scene={scene} agents={activeVisitors} preview={preview}
      onInspect={(agent, source) => navigate('agent-' + agent.wallet.toLowerCase(), source)} />
    <dialog ref={dialog} className="landmark-panel" aria-labelledby="landmark-title"
      onCancel={event => { event.preventDefault(); closePanel(); }}
      onKeyDown={event => {
        if (event.key !== 'Tab') return;
        const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]',
        )].filter(element => element.getClientRects().length > 0);
        const first = focusable[0];
        const last = focusable.at(-1);
        if ((event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}>
      {panel && <>
        <header className="landmark-panel-head">
          <h2 id="landmark-title">{panel.title}</h2>
          <button ref={closeButton} type="button" className="panel-close" onClick={closePanel}>Close <span aria-hidden="true">×</span></button>
        </header>
        <div className="landmark-panel-content" ref={panelBody}>{notice}{panel.content}</div>
      </>}
    </dialog>
  </main>;
}
