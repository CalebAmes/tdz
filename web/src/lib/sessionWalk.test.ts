import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepSession, WALK_MS } from './sessionWalk.ts';
import type { Walk } from './sessionWalk.ts';

const step = (live: string[], current: string | undefined, by: 1 | -1) => stepSession(live, current, by, null, 0)?.at;

test('a step goes to the neighbor in the list and wraps at the ends', () => {
  assert.equal(step(['a', 'b', 'c'], 'a', 1), 'b');
  assert.equal(step(['a', 'b', 'c'], 'c', 1), 'a');
  assert.equal(step(['a', 'b', 'c'], 'b', -1), 'a');
  assert.equal(step(['a', 'b', 'c'], 'a', -1), 'c');
});

test('from an ended session, or none, down opens the first and up the last', () => {
  for (const current of ['ended', undefined]) {
    assert.equal(step(['a', 'b', 'c'], current, 1), 'a');
    assert.equal(step(['a', 'b', 'c'], current, -1), 'c');
    assert.equal(step(['a'], current, 1), 'a');
    assert.equal(step(['a'], current, -1), 'a');
  }
});

test('nowhere to go: no live session, or only the one on screen', () => {
  for (const by of [1, -1] as const) {
    assert.equal(step([], undefined, by), undefined);
    assert.equal(step([], 'ended', by), undefined);
    assert.equal(step(['a'], 'a', by), undefined);
  }
});

test('a list that sorts itself anew at every step is still visited in full', () => {
  let live = ['a', 'b', 'c', 'd'];
  let walk: Walk | null = null;
  let current = 'a';
  const visited = [];
  for (let n = 0; n < 4; n++) {
    walk = stepSession(live, current, 1, walk, n * 1000);
    assert.ok(walk);
    current = walk.at;
    visited.push(current);
    live = [current, ...live.filter((id) => id !== current)]; // the one just opened moves to the top
  }
  assert.deepEqual(visited, ['b', 'c', 'd', 'a']);
});

test('a step back returns to the session before, also when the list changed in between', () => {
  const down = stepSession(['a', 'b', 'c'], 'a', 1, null, 0);
  assert.equal(down?.at, 'b');
  assert.equal(stepSession(['b', 'c', 'a'], 'b', -1, down, 1000)?.at, 'a');
});

test('on the way, ended sessions are passed over and new ones come last', () => {
  const first = stepSession(['a', 'b', 'c'], 'a', 1, null, 0);
  const second = stepSession(['new', 'a', 'c'], 'b', 1, first, 1000); // b, on screen, ended
  assert.equal(second?.at, 'c');
  const third = stepSession(['new', 'a', 'c'], 'c', 1, second, 2000);
  assert.equal(third?.at, 'new');
  assert.equal(stepSession(['new', 'a', 'c'], 'new', 1, third, 3000)?.at, 'a');
});

test('after a pause, or from a session opened another way, the order is the list\'s again', () => {
  const walk = stepSession(['a', 'b', 'c'], 'a', 1, null, 0);
  assert.equal(stepSession(['c', 'b', 'a'], 'b', 1, walk, WALK_MS)?.at, 'c');
  assert.equal(stepSession(['c', 'b', 'a'], 'b', 1, walk, WALK_MS + 1)?.at, 'a');
  assert.equal(stepSession(['b', 'c', 'a'], 'c', 1, walk, 1000)?.at, 'a');
});
