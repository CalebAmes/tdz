import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isCommandKey } from './shortcuts.ts';
import { ZEN_THEMES, nextSwatch, zenOn, zenPlace, zenTheme, zenToast } from './zen.ts';

test('the stored choice counts only where zen mode is offered', () => {
  assert.equal(zenOn('1', true), true);
  assert.equal(zenOn('1', false), false, 'on a touch screen');
  assert.equal(zenOn(null, true), false);
  assert.equal(zenOn('0', true), false);
});

test('the stored theme; without one zen mode asks', () => {
  for (const { id } of ZEN_THEMES) assert.equal(zenTheme(id), id);
  assert.equal(zenTheme(null), null);
  assert.equal(zenTheme('gone'), null, 'a theme that no longer exists');
  assert.equal(ZEN_THEMES[0].id, 'deep-sea', 'the one highlighted at first');
});

test('the arrow keys in the picker', () => {
  const from = (key: string, columns: number) => ZEN_THEMES.map((_, at) => nextSwatch(key, at, columns));
  for (const columns of [5, 3, 2]) {
    assert.deepEqual(from('ArrowRight', columns), [1, 2, 3, 4, 0], 'to every one, and round at the end');
    assert.deepEqual(from('ArrowLeft', columns), [4, 0, 1, 2, 3]);
  }
  assert.deepEqual(from('ArrowDown', 5), [1, 2, 3, 4, 0], 'one row: like right');
  assert.deepEqual(from('ArrowUp', 5), [4, 0, 1, 2, 3]);
  assert.deepEqual(from('ArrowDown', 3), [3, 4, 4, 0, 1], 'three and two');
  assert.deepEqual(from('ArrowUp', 3), [3, 4, 4, 0, 1]);
  assert.deepEqual(from('ArrowDown', 2), [2, 3, 4, 4, 0], 'two, two and one');
  assert.deepEqual(from('ArrowUp', 2), [4, 4, 0, 1, 2]);
  assert.equal(nextSwatch('Enter', 1, 5), null);
});

test('every theme has all the colors', () => {
  const css = readFileSync(new URL('../styles/zen-themes.css', import.meta.url), 'utf8');
  const names = (id: string) => {
    const block = css.split(`:root[data-zen='${id}'],\n.zswatch--${id} {`)[1]?.split('}')[0] ?? '';
    return [...block.matchAll(/^ {2}(--[\w-]+):/gm)].map((match) => match[1]).sort();
  };
  const first = names(ZEN_THEMES[0].id);
  assert.ok(first.includes('--bg-0') && first.includes('--ansi-red'));
  for (const { id } of ZEN_THEMES) assert.deepEqual(names(id), first, id);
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

test('only errors pop up, and what needs an answer', () => {
  assert.equal(zenToast({ tone: 'error' }), true);
  assert.equal(zenToast({ tone: 'error', light: 'dead', action: {} }), true, 'a session that failed');
  assert.equal(zenToast({ tone: 'info', action: {} }), true, 'the browser copies only on a click');
  assert.equal(zenToast({ tone: 'info' }), false, 'Copied');
  assert.equal(zenToast({ tone: 'needs', light: 'waiting', action: {} }), false, 'its light says it');
  assert.equal(zenToast({ tone: 'turn', light: 'turn', action: {} }), false);
});
