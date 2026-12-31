import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCommandKey } from './shortcuts.ts';

const press = { key: 'b', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };

test('Cmd and the key alone is the shortcut', () => {
  assert.equal(isCommandKey(press, 'b'), true);
  assert.equal(isCommandKey({ ...press, key: 'B' }, 'b'), true, 'with Caps Lock on');
  assert.equal(isCommandKey({ ...press, key: 'ArrowDown' }, 'arrowdown'), true);
  assert.equal(isCommandKey({ ...press, key: 'n' }, 'b'), false);
  assert.equal(isCommandKey({ ...press, shiftKey: true }, 'b'), false);
  assert.equal(isCommandKey({ ...press, altKey: true }, 'b'), false);
});

test('Ctrl is the terminal\'s: Ctrl+B is the tmux prefix', () => {
  assert.equal(isCommandKey({ ...press, metaKey: false, ctrlKey: true }, 'b'), false);
  assert.equal(isCommandKey({ ...press, ctrlKey: true }, 'b'), false);
  assert.equal(isCommandKey({ ...press, metaKey: false }, 'b'), false, 'a plain b is typing');
});
