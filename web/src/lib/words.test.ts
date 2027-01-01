import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainWords } from './words.ts';

test('labels in sentence case', () => {
  assert.equal(plainWords('NEEDS YOU 2m'), 'Needs you 2m');
  assert.equal(plainWords('EXITED · code 3'), 'Exited · code 3');
  assert.equal(plainWords('STOPPED · SIGHUP'), 'Stopped · SIGHUP');
  assert.equal(plainWords('DETACHED · still running in tmux'), 'Detached · still running in tmux');
  assert.equal(plainWords('NO SIGNAL'), 'No signal');
  assert.equal(plainWords(''), '');
});
