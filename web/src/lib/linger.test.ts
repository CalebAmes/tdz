import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linger, nextExpiry } from './linger.ts';
import type { Lingering } from './linger.ts';

const id = (s: string) => s;
const keys = (entries: Lingering<string>[]) => entries.map((e) => (e.leaving ? '-' : '') + e.key);

test('items that are present are listed in their own order', () => {
  const first = linger([], ['a', 'b', 'c'], id, 1000, 300);
  assert.deepEqual(keys(first), ['a', 'b', 'c']);
  assert.deepEqual(keys(linger(first, ['c', 'a', 'b'], id, 1100, 300)), ['c', 'a', 'b']);
});

test('an item that left stays where it was, marked as leaving, until its time is up', () => {
  const first = linger([], ['a', 'b', 'c'], id, 1000, 300);
  const second = linger(first, ['a', 'c'], id, 1100, 300);
  assert.deepEqual(keys(second), ['a', '-b', 'c']);
  assert.equal(nextExpiry(second), 1400);
  // still there a little later, with the same deadline
  const third = linger(second, ['a', 'c'], id, 1300, 300);
  assert.deepEqual(keys(third), ['a', '-b', 'c']);
  assert.equal(nextExpiry(third), 1400);
  assert.deepEqual(keys(linger(third, ['a', 'c'], id, 1400, 300)), ['a', 'c']);
});

test('the first and the last item can leave, and several at once keep their order', () => {
  const first = linger([], ['a', 'b', 'c', 'd'], id, 0, 300);
  assert.deepEqual(keys(linger(first, ['b', 'c'], id, 10, 300)), ['-a', 'b', 'c', '-d']);
  assert.deepEqual(keys(linger(first, ['d'], id, 10, 300)), ['-a', '-b', '-c', 'd']);
  assert.deepEqual(keys(linger(first, [], id, 10, 300)), ['-a', '-b', '-c', '-d']);
});

test('an item that comes back while leaving is simply present again', () => {
  const first = linger([], ['a', 'b'], id, 0, 300);
  const second = linger(first, ['a'], id, 10, 300);
  const third = linger(second, ['a', 'b'], id, 20, 300);
  assert.deepEqual(keys(third), ['a', 'b']);
  assert.equal(nextExpiry(third), null);
});

test('a leaving entry keeps the last data it had', () => {
  const first = linger([], [{ id: 'x', n: 1 }], (o) => o.id, 0, 300);
  const second = linger(first, [], (o) => o.id, 10, 300);
  assert.deepEqual(second[0]?.item, { id: 'x', n: 1 });
});
