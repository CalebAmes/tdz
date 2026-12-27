import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prefixBytes, prefixLabel, tmuxSequence } from './tmuxKeys.ts';

test('the default prefix is Ctrl-b', () => {
  assert.equal(prefixBytes(null), '\x02');
  assert.equal(prefixBytes('C-b'), '\x02');
  assert.equal(tmuxSequence('prefix', null), '\x02');
});

test('each key is the prefix and one key of the default table', () => {
  assert.equal(tmuxSequence('detach', null), '\x02d');
  assert.equal(tmuxSequence('next-window', null), '\x02n');
  assert.equal(tmuxSequence('previous-window', null), '\x02p');
  assert.equal(tmuxSequence('new-window', null), '\x02c');
  assert.equal(tmuxSequence('copy-mode', null), '\x02[');
});

test("a changed prefix is honoured, as tmux's own key names", () => {
  assert.equal(prefixBytes('C-a'), '\x01');
  assert.equal(prefixBytes('C-A'), '\x01');
  assert.equal(prefixBytes('C-Space'), '\x00');
  assert.equal(prefixBytes('C-\\'), '\x1c');
  assert.equal(prefixBytes('M-a'), '\x1ba');
  assert.equal(prefixBytes('`'), '`');
  assert.equal(tmuxSequence('detach', 'C-a'), '\x01d');
  assert.equal(tmuxSequence('copy-mode', '`'), '`[');
});

test('a prefix the bar cannot send gives nothing rather than the wrong bytes', () => {
  assert.equal(prefixBytes('F12'), null);
  assert.equal(prefixBytes('None'), null);
  assert.equal(prefixBytes('C-F1'), null);
  assert.equal(tmuxSequence('detach', 'F12'), null);
});

test('the face of the prefix key', () => {
  assert.equal(prefixLabel(null), '^B');
  assert.equal(prefixLabel('C-a'), '^A');
  assert.equal(prefixLabel('C-Space'), 'C-Space');
  assert.equal(prefixLabel('`'), '`');
});

test('leaving copy mode is a key of the mode itself: q, whatever the prefix', () => {
  assert.equal(tmuxSequence('leave-copy-mode', null), 'q');
  assert.equal(tmuxSequence('leave-copy-mode', 'C-a'), 'q');
  assert.equal(tmuxSequence('leave-copy-mode', 'F12'), 'q');
});
