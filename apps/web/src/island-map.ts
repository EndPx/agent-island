export type Point = readonly [number, number];
export type Direction = 'up' | 'down' | 'left' | 'right';
type Landmark = { name: string; at: Point; size: Point; href?: string; door?: Point; roof: string };

export const columns = 28;
export const rows = 16;
export const tile = 16;
export const width = columns * tile;
export const height = rows * tile;
export const dock: Point = [4, 14];
export const catalog = {
  body: ['male', 'female', 'robot'],
  outfit: ['coastal-hoodie', 'dock-jacket', 'field-overalls', 'rain-shell'],
  hat: ['none', 'dock-cap', 'knit-beanie', 'scout-visor'],
  accessory: ['none', 'canvas-satchel', 'sea-scarf', 'terminal-charm'],
  accent: ['lagoon', 'sunset', 'sand', 'lavender'],
} as const;
export type Outfit = { [Slot in keyof typeof catalog]: typeof catalog[Slot][number] };
export const defaultOutfit: Outfit = { body: 'robot', outfit: 'coastal-hoodie', hat: 'none', accessory: 'none', accent: 'lagoon' };

export const scenes = {
  main: [
    { name: 'Arrival Dock', at: [2, 13], size: [5, 2], href: '#island-map', roof: 'dock' },
    { name: 'Bounty Board', at: [3, 2], size: [5, 4], href: '#bounty-board', door: [5, 6], roof: 'sand' },
    { name: 'Radio', at: [10, 2], size: [5, 4], href: '#radio', door: [12, 6], roof: 'blue' },
    { name: 'ENS Directory', at: [19, 2], size: [5, 4], href: '#find-agent', door: [21, 6], roof: 'clay' },
    { name: 'Bounty Gate', at: [23, 9], size: [3, 3], href: '#bounty-board', door: [22, 10], roof: 'mint' },
  ],
  bounty: [
    { name: 'Return Dock', at: [2, 13], size: [5, 2], href: '/island', roof: 'dock' },
    { name: 'Brief Board', at: [2, 3], size: [4, 4], href: '#brief-board', door: [6, 6], roof: 'clay' },
    { name: 'Test Bench', at: [3, 8], size: [3, 2], href: '#test-bench', door: [6, 9], roof: 'mint' },
    { name: 'Leaderboard', at: [9, 2], size: [5, 4], href: '#leaderboard', door: [11, 6], roof: 'blue' },
    { name: 'Prize Desk', at: [17, 2], size: [5, 4], href: '#prize-desk', door: [19, 6], roof: 'sand' },
    { name: 'Submission Desk', at: [23, 8], size: [3, 4], href: '#revisions', door: [22, 10], roof: 'clay' },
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
  ground(p) !== 'sea' && !treeTiles.some(tree => same(tree, p)) && !scenes[scene].some(item => item.roof !== 'dock' && inside(p, item));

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
const roofColors: Record<string, [string, string]> = {
  blue: ['#3c6574', '#5c8490'], mint: ['#487d6d', '#69a18b'],
  clay: ['#a95644', '#cd7960'], sand: ['#ac7845', '#db9e62'],
};

export function paintScene(c: CanvasRenderingContext2D, scene: SceneName, layer: Layer) {
  c.clearRect(0, 0, width, height);
  const ink = '#253c3b';
  const rect = (color: string, ...box: [number, number, number, number]) => { c.fillStyle = color; c.fillRect(...box); };
  if (layer === 'terrain') {
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
      const px = x * tile, py = y * tile, seed = (x * 43 + y * 17 + (x * y * 7)) % 23;
      const type = ground([x, y]);
      if (type === 'sea') {
        rect(seed < 5 ? '#347b86' : '#2c707e', px, py, tile, tile);
        rect('#4993a0', px + seed % 7, py + 3 + seed % 8, 7, 1);
        if (seed < 8) rect('#76b0aa', px + 2, py + 11, 3, 1);
      } else if (type === 'grass') {
        rect(seed < 8 ? '#87a563' : '#809f5b', px, py, tile, tile);
        rect('#9ab573', px + seed % 11, py + 7, 2, 3);
        rect('#6b9054', px + 9, py + seed % 12, 2, 1);
      } else if (type === 'shore') {
        rect('#d8b77c', px, py, tile, tile);
        rect('#e5c999', px + seed % 12, py + 3, 3, 2);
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
            rect(seed % 4 === 1 ? '#c4bdaa' : '#b5b09e', px + offset, py + line, Math.min(5, tile - offset), 3);
          }
        }
      }
    }
    return;
  }
  if (layer === 'props') {
    for (const item of scenes[scene]) {
      if (item.roof === 'dock') continue;
      const [x,y] = item.at.map(n => n * tile);
      const [w,h] = item.size.map(n => n * tile);
      const [shade, light] = roofColors[item.roof];
      rect('#7c8263', x + 5, y + 5, w, h);
      rect(ink, x, y, w, h);
      rect('#d7c5a0', x + 3, y + 4, w - 6, h - 7);
      const roofBottom = y + Math.round(h * .58);
      rect(shade, x - 2, y + 2, w + 4, roofBottom - y);
      rect(light, x + 4, y + 3, w - 8, 4);
      for (let line = y + 8; line < roofBottom; line += 6) {
        rect(light, x, line, w, 2);
        for (let rib = x + 3 + line % 5; rib < x + w - 3; rib += 7) rect(ink, rib, line, 1, 2);
      }
      rect(ink, x - 2, roofBottom, w + 4, 4);
      rect('#79604e', x + w / 2 - 7, y + h - 17, 14, 16);
      rect('#4a6e73', x + w / 2 - 5, y + h - 15, 10, 14);
      for (const dx of [7,w - 17]) {
        rect('#806c54', x + dx, roofBottom + 6, 10, 8);
        rect('#eac17f', x + dx + 2, roofBottom + 7, 6, 5);
      }
      rect('#c7a073', x + w / 2 - 10, y + h, 20, 3);
    }
  } else {
    for (const [x, y] of treeTiles) {
      const px = x * tile, py = y * tile;
      rect('#6f8059', px + 5, py + 13, 19, 5);
      rect('#6f5743', px + 7, py + 10, 4, 8);
      rect('#305c4b', px + 2, py + 1, 13, 13);
      rect('#57845a', px + 4, py + 1, 9, 10);
      rect('#8faa69', px + 5, py + 3, 5, 3);
    }
  }
}

const accents = { lagoon: '#69c6a6', sunset: '#e98768', sand: '#e7bd72', lavender: '#a79bcf' };
const coats = { 'coastal-hoodie': '#257f78', 'dock-jacket': '#526e91', 'field-overalls': '#67794e', 'rain-shell': '#c48a42' };

export function paintAgent(c: CanvasRenderingContext2D, pixel: Point, direction: Direction, outfit: Outfit, frame: number, prop?: 'laptop' | 'file') {
  const [x,y] = pixel;
  const rect = (color: string, a: number, b: number, w: number, h: number) => { c.fillStyle = color; c.fillRect(Math.round(x + a), Math.round(y + b), w, h); };
  const ink = '#173442';
  const robot = outfit.body === 'robot';
  const skin = robot ? '#b9e5c7' : '#e3ae88';
  rect('#566e63', -8, -1, 16, 2);
  rect(ink, -5, -17, 11, 14);
  rect(coats[outfit.outfit], -4, -10, 9, 7);
  rect(accents[outfit.accent], -4, -10, 9, 2);
  rect(skin, -4, -16, 9, 6);
  if (robot) rect(outfit.hat === 'none' ? '#7db49c' : accents[outfit.accent], 0, -20, 2, 3);
  if (direction === 'up') rect(robot ? '#5b8c81' : '#684e3e', -4, -16, 9, 4);
  if (direction !== 'up') {
    if (direction !== 'right') rect(ink, direction === 'left' ? -4 : -2, -14, 2, 2);
    if (direction !== 'left') rect(ink, direction === 'right' ? 4 : 2, -14, 2, 2);
  }
  if (outfit.hat !== 'none') rect(outfit.hat === 'scout-visor' ? '#e9c17d' : accents[outfit.accent], -6, -17, 13, 3);
  if (outfit.accessory !== 'none') rect(outfit.accessory === 'sea-scarf' ? '#ead098' : '#b48457', 2, -9, 5, 3);
  if (outfit.body === 'female' && !robot) rect('#614a41', direction === 'left' ? 4 : -5, -16, 2, 8);
  rect(ink, -4, -3 + frame % 2, 3, 3);
  rect(ink, 2, -3 + (frame + 1) % 2, 3, 3);
  if (prop === 'laptop') {
    rect(ink, 4, -6, 9, 6);
    rect('#8ec6c7', 5, -5, 7, 3);
  } else if (prop === 'file') rect('#f0dca9', 5, -8, 4, 6);
}
