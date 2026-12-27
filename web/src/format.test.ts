import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatAgo, formatClock, formatDuration, formatMoment } from './format.ts';

test('every time of day is on the 24-hour clock', () => {
  const now = new Date(2026, 11, 1, 22, 30, 0).getTime();
  assert.equal(formatClock(new Date(2026, 11, 1, 21, 4, 9).getTime()), '21:04:09');
  assert.equal(formatMoment(new Date(2026, 11, 1, 21, 4, 9).getTime(), now), '21:04');
  assert.equal(formatMoment(new Date(2026, 11, 1, 0, 5, 0).getTime(), now), '00:05');
  // not today: the day comes with it, or "from disk 21:04" would read as this evening
  assert.equal(formatMoment(new Date(2026, 10, 30, 21, 4, 0).getTime(), now), '2026-11-30 21:04');
  assert.equal(formatMoment(new Date(2025, 11, 1, 9, 0, 0).getTime(), now), '2025-12-01 09:00');
});

test('formatDuration', () => {
  assert.equal(formatDuration(0), '00:00:00');
  assert.equal(formatDuration(3725), '01:02:05');
  assert.equal(formatDuration(2 * 86400 + 3725), '2d 01:02:05');
  assert.equal(formatDuration(-4), '00:00:00');
});

test('formatAgo', () => {
  const now = new Date(2026, 11, 1, 12, 0, 0).getTime();
  const ago = (seconds: number) => formatAgo(now - seconds * 1000, now);
  assert.equal(ago(0), 'just now');
  assert.equal(ago(59), 'just now');
  assert.equal(ago(-500), 'just now');
  assert.equal(ago(60), '1 min ago');
  assert.equal(ago(59 * 60 + 59), '59 min ago');
  assert.equal(ago(3600), '1 h ago');
  assert.equal(ago(23 * 3600), '23 h ago');
  assert.equal(ago(24 * 3600), 'yesterday');
  assert.equal(ago(2 * 86400), '2 days ago');
  assert.equal(ago(29 * 86400), '29 days ago');
  assert.equal(ago(30 * 86400), '2026-11-01');
  assert.equal(formatAgo(new Date(2025, 0, 9).getTime(), now), '2025-01-09');
});
