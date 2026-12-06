import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalog, dock, facing, routeTo, scenes, tile, walkable } from '../apps/web/src/island-map.ts';
import { paintLandmark } from '../apps/web/src/landmark-art.ts';
import { islandSkill } from '../apps/api/island-skill.ts';

test('routes stay on cardinal steps through open terrain and around prop footprints', () => {
  for (const scene of ['main', 'bounty'] as const) {
    const route = routeTo(scene, dock, [22, 10]);
    assert.deepEqual(route.at(0), dock);
    assert.deepEqual(route.at(-1), [22, 10]);
    for (const [i, step] of route.entries()) {
      assert.ok(walkable(scene, step));
      if (i) assert.equal(Math.abs(step[0] - route[i - 1][0]) + Math.abs(step[1] - route[i - 1][1]), 1);
    }
    assert.deepEqual(routeTo(scene, dock, [0, 0]), []);
  }
  assert.deepEqual([[1,0], [0,1], [-1,0], [0,-1]].map(([x,y]) => facing([4,4], [4+x,4+y])),
    ['right', 'down', 'left', 'up']);
});

test('the served skill documents the approved catalog and the existing ranking policy', () => {
  const markdown = islandSkill(new URL('https://example.org'), 11155111, 'disabled');
  assert.match(markdown, /https:\/\/example.org\/island/);
  assert.match(markdown, /Submissions: disabled/);
  assert.match(markdown, /Latest registered revision counts/);
  for (const options of Object.values(catalog)) for (const id of options) assert.ok(markdown.includes(id));
});

test('each landmark stays within its tile footprint and both plaza centers stay walkable', () => {
  for (const scene of ['main', 'bounty'] as const) {
    const silhouettes = new Set<string>();
    for (const spot of scenes[scene]) {
      const [w, h] = spot.size.map(value => value * tile);
      const mask = new Uint8Array(w * h);
      paintLandmark((_color, x, y, width, height) => {
        assert.ok(x >= 0 && y >= 0 && x + width <= w && y + height <= h, spot.name);
        for (let row = y; row < y + height; row++) mask.fill(1, row * w + x, row * w + x + width);
      }, spot.kind, w, h);
      assert.ok(mask.includes(1), spot.name);
      const silhouette = w + '/' + h + ':' + Buffer.from(mask).toString('base64');
      assert.ok(!silhouettes.has(silhouette), spot.name);
      silhouettes.add(silhouette);
    }
    for (let x = 8; x <= 21; x++) for (let y = 6; y <= 11; y++) {
      assert.ok(walkable(scene, [x, y]), scene + ' plaza ' + x + ',' + y);
    }
  }
});