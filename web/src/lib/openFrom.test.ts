import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insetFrom, rememberOrigin, takeOrigin } from './openFrom.ts';

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });

test('an origin is handed over once, and only while fresh', () => {
  rememberOrigin(box(10, 20, 110, 80), 1000);
  assert.deepEqual(takeOrigin(1200), box(10, 20, 110, 80));
  assert.equal(takeOrigin(1201), null);
  rememberOrigin(box(0, 0, 1, 1), 1000);
  assert.equal(takeOrigin(9000), null);
});

test('a card inside the view: the inset is the card', () => {
  assert.deepEqual(insetFrom(box(0, 0, 390, 800), box(12, 300, 378, 500)), [300, 12, 300, 12]);
});

test('a row to the left of the view: a sliver on the left edge at the row\'s height', () => {
  assert.deepEqual(insetFrom(box(600, 60, 1400, 860), box(250, 200, 560, 290)), [140, 800, 570, 0]);
});

test('an origin scrolled above the view never gives a negative or oversized inset', () => {
  const [top, right, bottom, left] = insetFrom(box(0, 0, 390, 800), box(10, -300, 380, -100));
  assert.deepEqual([top, right, left], [0, 10, 10]);
  assert.equal(bottom, 800);
});
