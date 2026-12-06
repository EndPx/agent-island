import { paintLandmark, type LandmarkKind } from './landmark-art.ts';
import type { Outfit } from '../../../packages/wardrobe.ts';
export { catalog, type Outfit } from '../../../packages/wardrobe.ts';

export type Point = readonly [number, number];
export type Direction = 'up' | 'down' | 'left' | 'right';
type Landmark = { name: string; at: Point; size: Point; href?: string; door?: Point; kind: LandmarkKind };

export const columns = 28;
export const rows = 16;
export const tile = 16;
export const width = columns * tile;
export const height = rows * tile;
export const dock: Point = [4, 14];
export const defaultOutfit: Outfit = { body: 'robot', outfit: 'coastal-hoodie', hat: 'none', accessory: 'none', accent: 'lagoon' };

export const scenes = {
  main: [
    { name: 'Arrival Dock', at: [2, 13], size: [5, 2], kind: 'dock' },
    { name: 'Bounty Board', at: [3, 2], size: [5, 4], href: '#bounty-board', door: [5, 6], kind: 'board' },
    { name: 'Radio', at: [10, 2], size: [5, 4], href: '#radio', door: [12, 6], kind: 'radio' },
    { name: 'ENS Directory', at: [19, 2], size: [5, 4], href: '#find-agent', door: [21, 6], kind: 'directory' },
    { name: 'Bounty Gate', at: [23, 9], size: [3, 3], href: '#bounty-board', door: [22, 10], kind: 'gate' },
  ],
  bounty: [
    { name: 'Return Dock', at: [2, 13], size: [5, 2], href: '/island', kind: 'dock' },
    { name: 'Brief Board', at: [2, 3], size: [4, 4], href: '#brief-board', door: [6, 6], kind: 'brief' },
    { name: 'Test Bench', at: [3, 8], size: [3, 2], href: '#test-bench', door: [6, 9], kind: 'bench' },
    { name: 'Leaderboard', at: [9, 2], size: [5, 4], href: '#leaderboard', door: [11, 6], kind: 'leaderboard' },
    { name: 'Prize Desk', at: [17, 2], size: [5, 4], href: '#prize-desk', door: [19, 6], kind: 'prize' },
    { name: 'Submission Desk', at: [23, 8], size: [3, 4], href: '#revisions', door: [22, 10], kind: 'submission' },
  ],
} satisfies Record<string, Landmark[]>;
export type SceneName = keyof typeof scenes;

const same = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];
const inside = ([x, y]: Point, item: Landmark) => x >= item.at[0] && y >= item.at[1] &&
  x < item.at[0] + item.size[0] && y < item.at[1] + item.size[1];

function ground([x, y]: Point): 'sea' | 'shore' | 'grass' | 'stone' | 'dock' {
  if (x >= 2 && x < 7 && y >= 12 && y < 15) return 'dock';
  if (x === 0 || x === columns - 1 || y === 0 || y > 13 || (y > 10 && x < 2)) return 'sea';
  if (x === 1 || x === columns - 2 || y === 1 || y === 13) return 'shore';
  if ((y >= 6 && y <= 11 && x >= 4 && x <= 23) || (x >= 3 && x <= 6 && y > 6)) return 'stone';
  return 'grass';
}

const treeTiles: Point[] = [[2,2],[7,2],[16,2],[25,2],[26,6],[26,12],[13,12],[16,12],[1,8],[7,12]];

export const walkable = (scene: SceneName, p: Point) => p[0] >= 0 && p[0] < columns && p[1] >= 0 && p[1] < rows &&
  ground(p) !== 'sea' && !treeTiles.some(tree => same(tree, p)) && !scenes[scene].some(item => item.kind !== 'dock' && inside(p, item));

export function routeTo(scene: SceneName, start: Point, end: Point): Point[] {
  if (!walkable(scene, start) || !walkable(scene, end)) return [];
  const key = ([x, y]: Point) => y * columns + x;
  const visited = new Map<number, Point | null>([[key(start), null]]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i];
    if (same(p, end)) {
      const path = [p];
      for (let prev = visited.get(key(p)); prev; prev = visited.get(key(prev))) path.unshift(prev);
      return path;
    }
    for (const next of [[p[0] + 1, p[1]], [p[0] - 1, p[1]], [p[0], p[1] + 1], [p[0], p[1] - 1]] as Point[]) {
      if (!visited.has(key(next)) && walkable(scene, next)) {
        visited.set(key(next), p);
        queue.push(next);
      }
    }
  }
  return [];
}

export const facing = (from: Point, to: Point): Direction =>
  from[0] < to[0] ? 'right' : from[0] > to[0] ? 'left' : from[1] > to[1] ? 'up' : 'down';

type Layer = 'terrain' | 'props' | 'foreground';
export function paintScene(c: CanvasRenderingContext2D, scene: SceneName, layer: Layer) {
  c.clearRect(0, 0, width, height);
  const rect = (color: string, ...box: [number, number, number, number]) => { c.fillStyle = color; c.fillRect(...box); };
  if (layer === 'terrain') {
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
      const px = x * tile, py = y * tile, seed = (x * 43 + y * 17 + (x * y * 7)) % 23;
      const type = ground([x, y]);
      if (type === 'sea') {
        rect(seed < 5 ? '#2b7486' : '#246879', px, py, tile, tile);
        rect('#418a97', px + seed % 7, py + 3 + seed % 8, 7, 1);
        if (seed < 8) rect('#6fada8', px + 2, py + 11, 3, 1);
        if (y > 0 && ground([x, y - 1]) === 'shore') {
          rect('#448e94', px, py, tile, 3);
          rect('#90bdb2', px + seed % 5, py + 2, 8, 1);
        }
      } else if (type === 'grass') {
        rect(seed < 8 ? '#86a45a' : '#7e9e55', px, py, tile, tile);
        rect('#9eb573', px + seed % 11, py + 7, 2, 3);
        rect('#6b9054', px + 9, py + seed % 12, 3, 1);
        if (seed < 6) {
          rect('#688950', px + 2, py + 11, 5, 3);
          rect('#acc278', px + 3, py + 10, 2, 2);
          rect(seed < 3 ? '#ecd49a' : '#d68a82', px + 6, py + 12, 2, 2);
        }
      } else if (type === 'shore') {
        rect('#d8b77c', px, py, tile, tile);
        rect('#e5c999', px + seed % 12, py + 3, 3, 2);
        rect('#c9a46e', px + (seed + 5) % 13, py + 10, 2, 1);
        rect('#efcf99', px + 4, py + 12, 2, .5);
        if (ground([x, y + 1]) === 'sea') {
          rect('#bd9a68', px, py + 13, tile, 3);
          rect('#ead4a2', px + seed % 6, py + 14, 8, .5);
        }
      } else if (type === 'dock') {
        rect('#9d714b', px, py, tile, tile);
        for (let line = 1; line < tile; line += 4) {
          rect('#c18f5c', px, py + line, tile, 2);
          rect('#684d39', px + seed % 12, py + line, 1, 2);
        }
      } else {
        rect('#a5a391', px, py, tile, tile);
        for (let line = 0; line < tile; line += 4) {
          for (let n = -4; n < tile; n += 6) {
            const offset = Math.max(0, n + (line % 8 ? 3 : 0));
            const shade = (seed + line + n) % 5;
            rect(shade === 1 ? '#c4bba5' : shade === 2 ? '#aca896' : '#b8b19d',
              px + offset, py + line, Math.min(5, tile - offset), 3);
            if (shade === 1) rect('#d2c8b0', px + offset, py + line, Math.min(4, tile - offset), .5);
          }
        }
      }
    }
    return;
  }
  if (layer === 'props') {
    for (const item of scenes[scene]) {
      const [x, y] = item.at.map(value => value * tile);
      const [w, h] = item.size.map(value => value * tile);
      paintLandmark((color, px, py, pw, ph) => rect(color, x + px, y + py, pw, ph), item.kind, w, h);
    }
    // Light posts sit at the north and south edges of the plazas.
    for (const [col, row] of [[8,5.65], [16,5.65], [8,12.25], [20,12.25]]) {
      const x = col * tile, y = row * tile;
      rect('#596555', x - 2, y, 8, 2);
      rect('#253d44', x, y - 8, 2, 9);
      rect('#253d44', x - 2, y - 12, 6, 5);
      rect('#e9be6b', x - 1, y - 11, 4, 3);
      rect('#fcdf99', x, y - 10.5, 2, 2);
    }
  } else {
    for (const [x, y] of treeTiles) {
      const px = x * tile, py = y * tile;
      rect('#6d8059', px + 4, py + 14, 16, 4);
      rect('#72523b', px + 7, py + 9, 4, 8);
      rect('#986d44', px + 7, py + 12, 2, 4);
      rect('#2d5542', px + 1, py + 3, 15, 9);
      rect('#2d5542', px + 4, py + 1, 10, 13);
      rect('#4f804f', px + 2, py + 4, 12, 7);
      rect('#629450', px + 5, py + 2, 8, 5);
      rect('#90ae61', px + 4, py + 4, 4, 3);
      rect('#7da65a', px + 9, py + 2, 3, 2);
      rect('#3a6845', px + 10, py + 9, 4, 3);
    }
  }
}

const accents = { lagoon: '#69c6a6', sunset: '#e98768', sand: '#e7bd72', lavender: '#a79bcf' };
const coats = { 'coastal-hoodie': '#257f78', 'dock-jacket': '#526e91', 'field-overalls': '#67794e', 'rain-shell': '#c48a42' };
const hats = {
  'dock-cap': [[-5, -17, 11, 3], [-3, -19, 8, 3]],
  'knit-beanie': [[-5, -18, 11, 3], [-3, -21, 7, 3], [-1, -22, 4, 1]],
  'scout-visor': [[-6, -17, 13, 2], [-4, -18, 9, 1]],
} as const;

export function paintAgent(c: CanvasRenderingContext2D, pixel: Point, direction: Direction, outfit: Outfit, frame: number, prop?: 'laptop' | 'file') {
  const [x,y] = pixel;
  const rect = (color: string, a: number, b: number, w: number, h: number) => {
    c.fillStyle = color;
    c.fillRect(Math.round((x + a) * 2) / 2, Math.round((y + b) * 2) / 2, w, h);
  };
  const ink = '#173442';
  const robot = outfit.body === 'robot';
  const female = outfit.body === 'female';
  const skin = robot ? '#b9e5c7' : '#e3ae88';
  const accent = accents[outfit.accent];
  rect('#465e53', -7, -1, 14, 2);
  rect(ink, female ? -5 : -6, -11, female ? 10 : 12, 9);
  rect(coats[outfit.outfit], female ? -4 : -5, -10, female ? 8 : 10, 6);
  if (outfit.outfit === 'field-overalls') {
    rect(accent, -3, -10, 1, 4);
    rect(accent, 2, -10, 1, 4);
    rect('#e6b77e', -2, -6.5, 4, 1);
  } else {
    rect(accent, -3, -10, 6, 1.5);
    rect(outfit.outfit === 'rain-shell' ? '#f1c87f' : '#caceb0', -.5, -8, .5, 4);
  }
  rect(ink, robot ? -6 : -5, -18, robot ? 12 : 10, 8);
  rect(skin, robot ? -5 : -4, -16.5, robot ? 10 : 8, 5.5);
  if (robot) {
    rect(accent, -1, -21, 2, 3);
    rect('#77aa94', -5, -12, 10, 1.5);
    rect('#e5faf0', -4, -16, 7, .5);
  } else {
    rect('#674c3c', -4, -17.5, 8, 2);
    if (female) rect('#674c3c', direction === 'left' ? 3.5 : -5, -16, 2, 7);
  }
  if (direction === 'up') rect(robot ? '#5b8c81' : '#684e3e', -4, -16, 8, 4);
  if (direction !== 'up') {
    if (direction !== 'right') rect(ink, direction === 'left' ? -4 : -2, -14, 2, 2);
    if (direction !== 'left') rect(ink, direction === 'right' ? 4 : 2, -14, 2, 2);
  }
  if (outfit.hat !== 'none') {
    for (const [a,b,w,h] of hats[outfit.hat]) rect(accent, a, b, w, h);
    rect('#f2d8a4', -2, -17, 3, .5);
  }
  if (outfit.accessory === 'canvas-satchel') { rect('#794b34', 2, -9, 4, 4); rect('#d4a670', 3, -8, 3, 2); }
  if (outfit.accessory === 'sea-scarf') { rect('#ead098', -4, -11, 8, 1.5); rect(accent, 2, -10, 2, 4); }
  if (outfit.accessory === 'terminal-charm') { rect(ink, 3, -8, 3, 3); rect('#8ee4c1', 3.5, -7.5, 2, 1.5); }
  rect(ink, -4, -3 + frame % 2, 3, 3);
  rect(ink, 2, -3 + (frame + 1) % 2, 3, 3);
  if (prop === 'laptop') {
    rect(ink, 4, -6, 9, 6);
    rect('#8ec6c7', 5, -5, 7, 3);
  } else if (prop === 'file') rect('#f0dca9', 5, -8, 4, 6);
}
