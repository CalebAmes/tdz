import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrollSpeed, slotAt, withHeld } from './reorder.ts';

test('a dragged row lands at the place nearest to it', () => {
  const rows = [28, 28, 28];
  assert.deepEqual([0, 14, 15, 42, 43, 70, 71, 84].map((top) => slotAt(top, rows, 0)), [0, 0, 1, 1, 2, 2, 3, 3]);
  assert.equal(slotAt(0, [], 8), 0);
});

test('a high row is passed when half of it is, a low one sooner; the gap counts', () => {
  assert.equal(slotAt(50, [100, 20], 8), 0);
  assert.equal(slotAt(55, [100, 20], 8), 1);
  assert.equal(slotAt(122, [100, 20], 8), 1);
  assert.equal(slotAt(123, [100, 20], 8), 2);
});

const list = (text: string) => text.split(' ').map((id) => ({ id }));
const drawn = (text: string, id: string, after: string[]) => withHeld(list(text), { id, after }).map((i) => i.id).join(' ');

test('the list is drawn with the held row where the hand has it', () => {
  assert.equal(drawn('a b c d', 'a', ['c', 'd']), 'b a c d');
  assert.equal(drawn('a b c d', 'd', ['a', 'b', 'c']), 'd a b c');
  assert.equal(drawn('a b c d', 'b', []), 'a c d b');
  const items = list('a b');
  assert.equal(withHeld(items, null), items);
});

test('sessions that start or end meanwhile are neither lost nor drawn twice', () => {
  assert.equal(drawn('new a b d', 'd', ['b', 'c']), 'new a d b');
  assert.equal(drawn('a b d', 'a', ['c', 'd']), 'b a d', 'the one below it has ended');
  assert.equal(drawn('a b', 'a', ['c', 'd']), 'b a', 'all below it have');
  assert.equal(drawn('a b', 'gone', ['a']), 'a b', 'it has itself');
});

test('a list scrolls near its edges only, and faster toward them', () => {
  assert.equal(scrollSpeed(300, 100, 500), 0);
  assert.ok(scrollSpeed(140, 100, 500) < 0 && scrollSpeed(460, 100, 500) > 0);
  assert.ok(scrollSpeed(101, 100, 500) < scrollSpeed(140, 100, 500));
  assert.equal(scrollSpeed(900, 100, 500), scrollSpeed(500, 100, 500), 'past the edge is as fast as at it');
});
