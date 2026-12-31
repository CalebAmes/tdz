import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findPlace } from './scrollPlace.ts';

const lines = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => 'line ' + (from + i));

test('the same text is found again, whatever was added below or dropped above', () => {
  const place = { top: 40, above: 60, rows: lines(40, 52) };
  assert.equal(findPlace(place, lines(0, 100)), 40);
  assert.equal(findPlace(place, lines(0, 500)), 40);
  assert.equal(findPlace(place, lines(30, 500)), 10);
});

test('text that is there several times: the nearest place', () => {
  const repeated = [...Array(50)].flatMap(() => ['', '---']);
  assert.equal(findPlace({ top: 40, above: 10, rows: ['', '---'] }, repeated), 40);
  assert.equal(findPlace({ top: 41, above: 10, rows: ['', '---'] }, repeated), 40);
});

test('text that is gone: as far above the live screen as before', () => {
  assert.equal(findPlace({ top: 40, above: 60, rows: ['gone'] }, lines(0, 200)), 140);
  assert.equal(findPlace({ top: 40, above: 60, rows: ['gone'] }, lines(0, 20)), 0);
});
