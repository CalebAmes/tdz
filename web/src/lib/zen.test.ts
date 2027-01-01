import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCommandKey } from './shortcuts.ts';
import { plainWords, zenOn, zenPlace, zenToast } from './zen.ts';

test('the stored choice counts only where zen mode is offered', () => {
  assert.equal(zenOn('1', true), true);
  assert.equal(zenOn('1', false), false, 'on a touch screen');
  assert.equal(zenOn(null, true), false);
  assert.equal(zenOn('0', true), false);
});

test('every other page leads to the session that was open last', () => {
  for (const path of ['/', '/agents', '/agents/edit', '/archive/notes/a.md', '/system', '/sessionsx']) {
    assert.equal(zenPlace(path, 'abc'), '/sessions/abc', path);
    assert.equal(zenPlace(path, null), '/sessions', path);
  }
});

test('the sessions and the new-session dialog stay where they are', () => {
  for (const path of ['/sessions', '/sessions/abc', '/sessions/new']) assert.equal(zenPlace(path, 'xyz'), null, path);
});

test('the shortcut is Cmd and the period', () => {
  const press = { key: '.', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
  assert.equal(isCommandKey(press, '.'), true);
  assert.equal(isCommandKey({ ...press, metaKey: false }, '.'), false, 'typing');
  assert.equal(isCommandKey({ ...press, key: 'Escape', metaKey: false }, '.'), false, "Esc is the agent's");
  assert.equal(isCommandKey({ ...press, shiftKey: true }, '.'), false, 'shows hidden files elsewhere');
});

test('labels in sentence case', () => {
  assert.equal(plainWords('NEEDS YOU 2m'), 'Needs you 2m');
  assert.equal(plainWords('EXITED · code 3'), 'Exited · code 3');
  assert.equal(plainWords('STOPPED · SIGHUP'), 'Stopped · SIGHUP');
  assert.equal(plainWords('DETACHED · still running in tmux'), 'Detached · still running in tmux');
  assert.equal(plainWords(''), '');
});

test('only errors pop up, and what needs an answer', () => {
  assert.equal(zenToast({ tone: 'error' }), true);
  assert.equal(zenToast({ tone: 'error', light: 'dead', action: {} }), true, 'a session that failed');
  assert.equal(zenToast({ tone: 'info', action: {} }), true, 'the browser copies only on a click');
  assert.equal(zenToast({ tone: 'info' }), false, 'Copied');
  assert.equal(zenToast({ tone: 'needs', light: 'waiting', action: {} }), false, 'its light says it');
  assert.equal(zenToast({ tone: 'turn', light: 'turn', action: {} }), false);
});
