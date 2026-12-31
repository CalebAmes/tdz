import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterCtrlUse, CTRL_LOCK_WINDOW_MS, ctrlChar, isNewLineKey, keySequence, NEW_LINE, tapCtrl, withCtrl } from './keys.ts';

const normal = { applicationCursor: false };
const app = { applicationCursor: true };

test('arrows follow the cursor key mode (DECCKM)', () => {
  assert.equal(keySequence('up', normal), '\x1b[A');
  assert.equal(keySequence('down', normal), '\x1b[B');
  assert.equal(keySequence('right', normal), '\x1b[C');
  assert.equal(keySequence('left', normal), '\x1b[D');
  assert.equal(keySequence('up', app), '\x1bOA');
  assert.equal(keySequence('left', app), '\x1bOD');
  assert.equal(keySequence('home', normal), '\x1b[H');
  assert.equal(keySequence('end', app), '\x1bOF');
});

test('with Ctrl, cursor keys carry the modifier in both modes', () => {
  assert.equal(keySequence('up', normal, true), '\x1b[1;5A');
  assert.equal(keySequence('right', app, true), '\x1b[1;5C');
  assert.equal(keySequence('pageup', normal, true), '\x1b[5;5~');
  assert.equal(keySequence('backspace', normal, true), '\b');
});

test('fixed keys', () => {
  assert.equal(keySequence('esc', app), '\x1b');
  assert.equal(keySequence('tab', normal), '\t');
  assert.equal(keySequence('shift-tab', normal), '\x1b[Z');
  assert.equal(keySequence('enter', normal), '\r');
  assert.equal(keySequence('backspace', normal), '\x7f');
  assert.equal(keySequence('delete', normal), '\x1b[3~');
  assert.equal(keySequence('pageup', app), '\x1b[5~');
  assert.equal(keySequence('pagedown', normal), '\x1b[6~');
  assert.equal(keySequence('ctrl-c', normal), '\x03');
  assert.equal(keySequence('ctrl-d', normal), '\x04');
  assert.equal(keySequence('slash', normal), '/');
  assert.equal(keySequence('esc', normal, true), '\x1b', 'keys without a Ctrl form are sent plain');
});

test('Ctrl with a letter gives the control character, in either case', () => {
  assert.equal(ctrlChar('c'), '\x03');
  assert.equal(ctrlChar('C'), '\x03');
  assert.equal(ctrlChar('a'), '\x01');
  assert.equal(ctrlChar('z'), '\x1a');
  assert.equal(ctrlChar('['), '\x1b');
  assert.equal(ctrlChar(' '), '\x00');
  assert.equal(ctrlChar('\\'), '\x1c');
  assert.equal(ctrlChar('_'), '\x1f');
  assert.equal(ctrlChar('?'), '\x7f');
});

test('Ctrl with anything else has no control form', () => {
  assert.equal(ctrlChar('é'), null);
  assert.equal(ctrlChar('1'), null);
  assert.equal(ctrlChar('ab'), null, 'more than one character (an autocorrected word)');
  assert.equal(ctrlChar(''), null);
});

test('sticky Ctrl: tap arms, quick second tap locks, tap again releases', () => {
  assert.equal(tapCtrl('off', 0), 'armed');
  assert.equal(tapCtrl('armed', CTRL_LOCK_WINDOW_MS - 1), 'locked');
  assert.equal(tapCtrl('armed', CTRL_LOCK_WINDOW_MS + 1), 'off', 'a slow second tap changes its mind');
  assert.equal(tapCtrl('locked', 5000), 'off');
});

test('sticky Ctrl: one-shot is used up by a key, locked stays', () => {
  assert.equal(afterCtrlUse('armed'), 'off');
  assert.equal(afterCtrlUse('locked'), 'locked');
  assert.equal(withCtrl('c'), '\x03');
  assert.equal(withCtrl('hello'), 'hello', 'a whole word (autocorrect) goes as typed');
});

test('Shift+Enter alone is a new line, sent as Alt+Enter', () => {
  const press = { key: 'Enter', shiftKey: true, ctrlKey: false, altKey: false, metaKey: false, isComposing: false };
  assert.equal(NEW_LINE, '\x1b\r');
  assert.equal(isNewLineKey(press), true);
  assert.equal(isNewLineKey({ ...press, shiftKey: false }), false, 'plain Enter still sends');
  assert.equal(isNewLineKey({ ...press, ctrlKey: true }), false);
  assert.equal(isNewLineKey({ ...press, metaKey: true }), false);
  assert.equal(isNewLineKey({ ...press, isComposing: true }), false, 'an input method is using the key');
  assert.equal(isNewLineKey({ ...press, key: 'a' }), false);
});
