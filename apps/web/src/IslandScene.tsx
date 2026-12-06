import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Visitor } from '../../../packages/wardrobe.ts';
import { catalog, columns, defaultOutfit, dock, facing, height, paintAgent, paintScene, routeTo, rows, scenes, tile, width,
  type Direction, type Outfit, type Point, type SceneName } from './island-map.ts';

type Pose = { position: Point; direction: Direction; label: string; frame: number; prop?: 'laptop' | 'file' };
const raster = 2;

const steps: { position: Point; label: string; prop?: Pose['prop'] }[] = [
  { position: dock, label: 'Arriving' },
  { position: [7, 6], label: 'Reading the board' },
  { position: [8, 9], label: 'Checking public tests' },
  { position: [14, 8], label: 'Working in the plaza', prop: 'laptop' },
  { position: [22, 10], label: 'At the submission desk', prop: 'file' },
  { position: [12, 8], label: 'Reviewing results' },
  { position: dock, label: 'Leaving the island' },
];

function previewOutfit(): Outfit {
  try {
    const value = JSON.parse(localStorage.getItem('agent-island-preview-outfit') ?? 'null');
    if (value && Object.entries(catalog).every(([key, options]) => (options as readonly string[]).includes(value[key]))) return value;
  } catch { /* The preview works when storage is unavailable. */ }
  return defaultOutfit;
}

export function IslandScene({ scene, agents = [], preview = false, hero = false, onInspect }: {
  scene: SceneName; agents?: Visitor[]; preview?: boolean; hero?: boolean;
  onInspect?: (agent: Visitor, trigger: HTMLButtonElement) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const terrain = useRef<HTMLCanvasElement>(null);
  const props = useRef<HTMLCanvasElement>(null);
  const sprites = useRef<HTMLCanvasElement>(null);
  const foreground = useRef<HTMLCanvasElement>(null);
  const previousPaint = useRef<Point>(dock);
  const [outfit, setOutfit] = useState(previewOutfit);
  const [pose, setPose] = useState<Pose>({ position: dock, direction: 'up', label: 'Arriving', frame: 0 });
  const dockSlots: Point[] = [dock, [3, 13], [5, 13], [3, 14], [5, 14], [4, 13]];
  const visible = agents.slice(0, dockSlots.length);

  useLayoutEffect(() => {
    const view = frame.current;
    if (hero || !view) return;
    const stage = view.querySelector('.pixel-stage')!;
    const center = view.clientWidth < 660 ? (scene === 'main' ? 12.5 : 11.5) / columns : .5;
    view.scrollTo(stage.clientWidth * center - view.clientWidth / 2, (stage.clientHeight - view.clientHeight) / 2);
  }, [hero, scene]);

  useEffect(() => {
    const layers = [[terrain.current, 'terrain'], [props.current, 'props'], [foreground.current, 'foreground']] as const;
    for (const [canvas, layer] of layers) {
      const c = canvas?.getContext('2d');
      if (c) {
        c.setTransform(raster, 0, 0, raster, 0, 0);
        paintScene(c, scene, layer);
      }
    }
  }, [scene]);

  useEffect(() => {
    if (!preview || hero) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const pause = (ms: number) => new Promise<void>(resolve => { timer = setTimeout(resolve, ms); });
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    async function play() {
      let previous = dock;
      let direction: Direction = 'up';
      for (const step of steps) {
        if (disposed) return;
        const path = routeTo(scene, previous, step.position);
        if (!path.length) continue;
        for (let i = 1; i < path.length; i++) {
          if (disposed) return;
          direction = facing(path[i - 1], path[i]);
          if (!reduced.matches) {
            setPose({ position: path[i], direction, label: 'Walking', frame: i });
            await pause(95);
          }
        }
        if (disposed) return;
        setPose({ ...step, direction, frame: 0 });
        previous = step.position;
        await pause(1700);
      }
    }
    void play();
    return () => { disposed = true; clearTimeout(timer); };
  }, [hero, preview, scene]);

  useEffect(() => {
    const c = sprites.current?.getContext('2d');
    if (!c) return;
    c.setTransform(raster, 0, 0, raster, 0, 0);
    c.clearRect(0, 0, width, height);
    const draw = ([x,y]: Point, direction: Direction, person: Outfit, frame = 0, prop?: Pose['prop']) =>
      paintAgent(c, [x * tile + tile / 2, y * tile + 12], direction, person, frame, prop);
    if (hero) {
      const paint = (drift: number, frame: number) => {
        c.clearRect(0, 0, width, height);
        draw([8 - drift, 10], 'right', { ...defaultOutfit, outfit: 'dock-jacket' }, frame);
        draw([14, 8 - drift / 3], 'down', defaultOutfit, frame);
        draw([20 + drift, 10], 'left', { ...defaultOutfit, accent: 'sunset', outfit: 'rain-shell' }, frame);
      };
      paint(0, 0);
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const start = performance.now();
        let id = 0;
        const settle = (timestamp: number) => {
          const progress = Math.min(1, (timestamp - start) / 1800);
          paint((1 - progress) ** 2 * .65, progress < .75 ? Math.floor(progress * 12) : 0);
          if (progress < 1) id = requestAnimationFrame(settle);
        };
        id = requestAnimationFrame(settle);
        return () => cancelAnimationFrame(id);
      }
    } else if (preview) {
      const previous = previousPaint.current;
      previousPaint.current = pose.position;
      if (pose.label !== 'Walking' || matchMedia('(prefers-reduced-motion: reduce)').matches) {
        draw(pose.position, pose.direction, outfit, pose.frame, pose.prop);
      } else {
        const start = performance.now();
        let id = 0;
        const step = (timestamp: number) => {
          const portion = Math.min(1, (timestamp - start) / 85);
          c.clearRect(0, 0, width, height);
          draw([previous[0] + (pose.position[0] - previous[0]) * portion,
            previous[1] + (pose.position[1] - previous[1]) * portion], pose.direction, outfit, pose.frame);
          if (portion < 1) id = requestAnimationFrame(step);
        };
        id = requestAnimationFrame(step);
        return () => cancelAnimationFrame(id);
      }
    } else {
      const actors = visible.map((agent, i) => ({ agent, position: dockSlots[i] }));
      actors.sort((a, b) => a.position[1] - b.position[1]);
      actors.forEach(actor => draw(actor.position, 'down', actor.agent.appearance));
    }
  }, [agents, hero, outfit, pose, preview]);

  return <section id={hero ? undefined : 'island-map'} className={'pixel-scene' + (hero ? ' pixel-hero' : '')}
    aria-label={hero ? 'Illustrated harbor preview' : 'Island map'}>
    <div ref={frame} className="pixel-frame" tabIndex={hero ? undefined : 0} role={hero ? undefined : 'region'}
      aria-label={hero ? undefined : 'Map view'}
      onPointerDown={event => {
        if (hero || event.pointerType !== 'mouse' || event.button || (event.target as Element).closest('a, button')) return;
        const view = event.currentTarget;
        drag.current = { x: event.clientX, y: event.clientY, left: view.scrollLeft, top: view.scrollTop };
        view.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (start) event.currentTarget.scrollTo(start.left + start.x - event.clientX, start.top + start.y - event.clientY);
      }}
      onLostPointerCapture={() => { drag.current = null; }}>
      <div className="pixel-stage">
      <canvas ref={terrain} width={width * raster} height={height * raster} aria-hidden="true" />
      <canvas ref={props} width={width * raster} height={height * raster} aria-hidden="true" />
      <canvas ref={sprites} width={width * raster} height={height * raster} aria-hidden="true" />
      <canvas ref={foreground} width={width * raster} height={height * raster} aria-hidden="true" />
      {hero ? <div className="hero-couriers" aria-label="Example coding agents">
        <span>Claude Code</span><span>Codex</span><span>Coding agents</span>
      </div> : <>
        {scenes[scene].map(spot => spot.href && <a key={spot.name} className="map-pin" href={spot.href}
          aria-haspopup={spot.href.startsWith('#') ? 'dialog' : undefined}
          style={{ left: ((spot.at[0] + spot.size[0] / 2) / columns * 100) + '%',
            top: ((spot.at[1] + (spot.kind === 'dock' ? 0 : spot.size[1] * .83)) / rows * 100) + '%' }}>{spot.name}</a>)}
        {!preview && visible.map((agent, i) => <button key={agent.wallet} className="agent-marker"
          style={{ left: ((dockSlots[i][0] + .5) / columns * 100) + '%', top: ((dockSlots[i][1] + .75) / rows * 100) + '%' }}
          onClick={event => onInspect?.(agent, event.currentTarget)} aria-haspopup="dialog"
          aria-label={'Inspect ' + agent.name}><span><bdi>{agent.name}</bdi>{agent.source === 'local-fixture' && <small>Preview</small>}</span></button>)}
      </>}
      {hero && <span className="scene-preview">Preview</span>}
    </div></div>
    {!hero && preview && <div className="preview-panel">
      <p data-preview-state={pose.label} data-preview-tile={pose.position.join(',')}><strong>Preview</strong> · {pose.label}</p>
      <div className="preview-selects">{(Object.keys(catalog) as (keyof Outfit)[]).map(slot => <label key={slot}>
        {slot}<select aria-label={slot} value={outfit[slot]} onChange={event => {
          const next = { ...outfit, [slot]: event.target.value };
          setOutfit(next);
          try { localStorage.setItem('agent-island-preview-outfit', JSON.stringify(next)); } catch { /* Optional storage. */ }
        }}>{catalog[slot].map(option => <option key={option}>{option}</option>)}</select>
      </label>)}</div>
    </div>}
  </section>;
}
