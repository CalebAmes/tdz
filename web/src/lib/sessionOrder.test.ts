import { test } from 'node:test';
import assert from 'node:assert/strict';
import { movedPlaces } from '../../../shared/session-order.ts';

/** A list written from the top down; a name in capitals has ended. Places with gaps, as they are after some were deleted. */
const listOf = (text: string) => text.split(' ').map((id, i, all) => ({ id, status: id === id.toLowerCase() ? ('running' as const) : ('exited' as const), place: (all.length - i) * 3 }));

function after(text: string, id: string, before: string | null): string {
  const list = listOf(text);
  const places = movedPlaces(list, { id, before });
  const next = list.map((s) => ({ ...s, place: places.get(s.id) ?? s.place }));
  assert.deepEqual(next.map((s) => s.place).sort(), list.map((s) => s.place).sort(), 'the same places, each given once');
  return next.sort((a, b) => b.place - a.place).map((s) => s.id).join(' ');
}

test('a session goes right above another one, up or down', () => {
  assert.equal(after('a b c d', 'd', 'b'), 'a d b c');
  assert.equal(after('a b c d', 'a', 'c'), 'b a c d');
  assert.equal(after('a b c d', 'c', 'a'), 'c a b d');
});

test('or below all the running ones', () => {
  assert.equal(after('a b c d', 'a', null), 'b c d a');
  assert.equal(after('a b X c Y', 'a', null), 'b X c a Y');
});

test('ended sessions keep their places among the others, and mark one', () => {
  assert.equal(after('a X b c', 'c', 'b'), 'a X c b');
  assert.equal(after('a X b c', 'c', 'X'), 'a c X b');
});

test('nothing moves when it is there already, or when one of the two is gone', () => {
  for (const [id, before] of [['a', 'b'], ['c', null], ['gone', 'a'], ['a', 'gone'], ['a', 'a']] as const) assert.equal(movedPlaces(listOf('a b c'), { id, before }).size, 0);
});

test('only the sessions between get another place, so that a move made twice is the same as once', () => {
  const list = listOf('a b c d');
  assert.deepEqual([...movedPlaces(list, { id: 'c', before: 'b' }).keys()], ['c', 'b']);
  assert.equal(after('a c b d', 'c', 'b'), 'a c b d');
});
