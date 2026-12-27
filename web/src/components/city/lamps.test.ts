import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FLICKER_MS, chooseRoof, lampLit, syncLamps } from './lamps.ts';
import type { Lamp } from './lamps.ts';

test('a lamp per session: added, recoloured, flickered out, dropped', () => {
  const lamps = new Map<string, Lamp>();
  syncLamps(lamps, [{ id: 'a', tone: 'busy' }, { id: 'b', tone: 'idle' }], 1000);
  assert.deepEqual([...lamps.keys()], ['a', 'b']);
  assert.equal(lamps.get('a')?.since, 1000);

  syncLamps(lamps, [{ id: 'a', tone: 'waiting' }, { id: 'b', tone: 'idle' }], 5000);
  assert.equal(lamps.get('a')?.tone, 'waiting');
  assert.equal(lamps.get('a')?.since, 5000, 'a change of colour flickers again');
  assert.equal(lamps.get('b')?.since, 1000, 'no change, no flicker');

  syncLamps(lamps, [{ id: 'a', tone: 'waiting' }], 6000);
  assert.equal(lamps.get('b')?.goneAt, 6000, 'the session ended: the lamp starts to go out');
  syncLamps(lamps, [{ id: 'a', tone: 'waiting' }], 6000 + FLICKER_MS - 1);
  assert.ok(lamps.has('b'));
  syncLamps(lamps, [{ id: 'a', tone: 'waiting' }], 6000 + FLICKER_MS);
  assert.ok(!lamps.has('b'));
});

test('a session that comes back while its lamp is going out keeps the lamp', () => {
  const lamps = new Map<string, Lamp>();
  syncLamps(lamps, [{ id: 'a', tone: 'busy' }], 0);
  syncLamps(lamps, [], 100);
  syncLamps(lamps, [{ id: 'a', tone: 'busy' }], 200);
  assert.equal(lamps.get('a')?.goneAt, null);
  assert.equal(lamps.get('a')?.since, 200);
});

test('lit: steady when working or idle, slow blink when waiting, flicker on change, dark once gone', () => {
  const lamp: Lamp = { id: 'a', tone: 'busy', since: 0, goneAt: null, home: 1 };
  assert.equal(lampLit(lamp, 50, true), true);
  assert.equal(lampLit(lamp, 150, true), false, 'flickering on');
  assert.equal(lampLit(lamp, 5000, true), true);
  assert.equal(lampLit({ ...lamp, tone: 'waiting' }, 1800 * 3 + 100, true), true);
  assert.equal(lampLit({ ...lamp, tone: 'waiting' }, 1800 * 3 + 1000, true), false);
  assert.equal(lampLit({ ...lamp, goneAt: 9000 }, 9000 + FLICKER_MS + 1, true), false);
});

test('a still frame shows every lamp of a running session lit', () => {
  assert.equal(lampLit({ id: 'a', tone: 'waiting', since: 0, goneAt: null, home: 1 }, 1000, false), true);
  assert.equal(lampLit({ id: 'a', tone: 'busy', since: 0, goneAt: 10, home: 1 }, 20, false), false);
});

test('roofs: the tallest free one in the wanted stretch, else the tallest free one in sight', () => {
  const roofs = [
    { id: 1, x: 50, h: 80 },
    { id: 2, x: 150, h: 120 },
    { id: 3, x: 250, h: 60 },
    { id: 4, x: 350, h: 140 },
  ];
  assert.equal(chooseRoof(roofs, new Set(), 0, 200), 2);
  assert.equal(chooseRoof(roofs, new Set([2]), 0, 200), 1);
  assert.equal(chooseRoof(roofs, new Set([1, 2]), 0, 200), 4, 'nothing free in the stretch');
  assert.equal(chooseRoof(roofs, new Set([1, 2, 3, 4]), 0, 200), null);
});
