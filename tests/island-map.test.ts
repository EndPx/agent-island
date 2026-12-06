import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalog, dock, facing, routeTo, walkable } from '../apps/web/src/island-map.ts';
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
