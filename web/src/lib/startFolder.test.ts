import { test } from 'node:test';
import assert from 'node:assert/strict';
import { folderInBox, opensShell } from './startFolder.ts';

test('a shell starts in the home folder, not in the one used last', () => {
  assert.equal(folderInBox(null, true, '~/code/last'), '~');
});

test('an agent starts from the suggestion, also after a look at the shell', () => {
  assert.equal(folderInBox(null, false, '~/code/last'), '~/code/last');
});

test('a folder the person chose stands for both', () => {
  assert.equal(folderInBox('~/code/mine', true, '~/code/last'), '~/code/mine');
  assert.equal(folderInBox('~/code/mine', false, '~/code/last'), '~/code/mine');
});

test('a box being emptied stays empty while it is typed in', () => {
  assert.equal(folderInBox('', true, '~/code/last'), '');
  assert.equal(folderInBox('', false, '~/code/last'), '');
});

test('which profiles open a shell', () => {
  assert.equal(opensShell({ agent: 'shell', command: '' }), true);
  assert.equal(opensShell({ agent: 'shell', command: 'fish' }), true);
  assert.equal(opensShell({ agent: 'custom', command: '' }), true);
  assert.equal(opensShell({ agent: 'claude', command: 'claude' }), false);
  assert.equal(opensShell(undefined), false);
});
