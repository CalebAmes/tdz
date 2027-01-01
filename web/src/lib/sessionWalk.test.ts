import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepSession, WALK_MS } from './sessionWalk.ts';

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

test('once the person puts the sessions in another order, the steps follow the list again', () => {
  const walk = stepSession(['a', 'b', 'c', 'd'], 'a', 1, null, 0);
  assert.equal(walk?.at, 'b');
  assert.equal(stepSession(['a', 'c', 'd', 'b'], 'b', -1, walk, 1000)?.at, 'd'); // b was dragged to the end
  assert.equal(stepSession(['a', 'b', 'd', 'c'], 'b', 1, walk, 1000)?.at, 'd');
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
  const on = stepSession(['a', 'b', 'c'], 'a', 1, null, 0);
  assert.equal(stepSession(['a', 'new', 'b', 'c'], 'b', -1, on, WALK_MS)?.at, 'a');
  assert.equal(stepSession(['a', 'new', 'b', 'c'], 'b', -1, on, WALK_MS + 1)?.at, 'new');
  assert.equal(stepSession(['a', 'new', 'b', 'c'], 'c', 1, on, 1000)?.at, 'a');
});
