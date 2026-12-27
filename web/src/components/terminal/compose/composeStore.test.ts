import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY_MAX, SESSIONS_MAX, STORAGE_KEY, entryFor, loadCompose, parseCompose, updateCompose, withDraft, withKept, withMoved, withSent, withTaken } from './composeStore.ts';
import type { KeyValueStore } from './composeStore.ts';

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & { items: Record<string, string> } {
  const items = { ...initial };
  return { items, getItem: (k) => items[k] ?? null, setItem: (k, v) => void (items[k] = v) };
}

test('drafts are kept per session', () => {
  let data = withDraft({}, 'a', 'hello', 1);
  data = withDraft(data, 'b', 'other', 2);
  assert.equal(entryFor(data, 'a').draft, 'hello');
  assert.equal(entryFor(data, 'b').draft, 'other');
  assert.equal(entryFor(data, 'c').draft, '');
});

test('an unchanged draft does not rewrite anything', () => {
  const data = withDraft({}, 'a', 'x', 1);
  assert.equal(withDraft(data, 'a', 'x', 5), data);
});

test('a delivered message clears the draft and goes on top of the history, without duplicates', () => {
  let data = withDraft({}, 'a', 'first', 1);
  data = withSent(data, 'a', 'first', 2);
  data = withSent(data, 'a', 'second', 3);
  data = withSent(data, 'a', 'first', 4);
  assert.deepEqual(entryFor(data, 'a'), { draft: '', history: [{ text: 'first' }, { text: 'second' }], touched: 4 });
});

test('a delivery does not clear a draft written while it was on its way', () => {
  let data = withDraft({}, 'a', 'the message', 1);
  data = withDraft(data, 'a', 'something new', 2);
  data = withSent(data, 'a', 'the message', 3);
  assert.equal(entryFor(data, 'a').draft, 'something new');
});

test('kept entries are flagged, and a later send of the same text clears the flag', () => {
  let data = withKept({}, 'a', 'did not get through', 'unsent', 1);
  data = withKept(data, 'a', 'my draft', 'draft', 2);
  data = withKept(data, 'a', '   ', 'draft', 3);
  assert.deepEqual(entryFor(data, 'a').history, [{ text: 'my draft', note: 'draft' }, { text: 'did not get through', note: 'unsent' }]);
  data = withSent(data, 'a', 'did not get through', 4);
  assert.deepEqual(entryFor(data, 'a').history[0], { text: 'did not get through' });
  assert.equal(entryFor(data, 'a').history.length, 2);
});

test('an empty send (just Enter) is not history', () => {
  const data = withSent(withSent({}, 'a', 'x', 1), 'a', '  ', 2);
  assert.deepEqual(entryFor(data, 'a').history, [{ text: 'x' }]);
});

test('history is capped', () => {
  let data = {};
  for (let i = 0; i < HISTORY_MAX + 5; i++) data = withSent(data, 'a', 'm' + i, i);
  const history = entryFor(data, 'a').history;
  assert.equal(history.length, HISTORY_MAX);
  assert.equal(history[0]?.text, 'm' + (HISTORY_MAX + 4));
});

test('only the most recently used sessions are kept', () => {
  let data = {};
  for (let i = 0; i < SESSIONS_MAX + 3; i++) data = withDraft(data, 's' + i, 'd', i + 1);
  assert.equal(Object.keys(data).length, SESSIONS_MAX);
  assert.equal(entryFor(data, 's0').draft, '', 'the oldest went');
  assert.equal(entryFor(data, 's' + (SESSIONS_MAX + 2)).draft, 'd');
});

test('malformed storage reads as empty, bad fields are repaired', () => {
  assert.deepEqual(parseCompose(null), {});
  assert.deepEqual(parseCompose('not json'), {});
  assert.deepEqual(parseCompose('[1,2]'), {});
  assert.deepEqual(parseCompose(JSON.stringify({ a: { draft: 5, history: ['ok', 7, { text: 'x', note: 'bogus' }, { text: 'y', note: 'unsent' }] }, b: null })), {
    a: { draft: '', history: [{ text: 'ok' }, { text: 'x' }, { text: 'y', note: 'unsent' }], touched: 0 },
  });
});

test('updates start from what is stored now (another tab may have written)', () => {
  const store = memoryStore();
  updateCompose(store, (d) => withDraft(d, 'a', 'from tab 1', 1));
  // another tab writes session b behind our back
  store.setItem(STORAGE_KEY, JSON.stringify({ ...JSON.parse(store.items[STORAGE_KEY] ?? '{}'), b: { draft: 'from tab 2', history: [], touched: 2 } }));
  updateCompose(store, (d) => withDraft(d, 'a', 'edited', 3));
  const data = loadCompose(store);
  assert.equal(entryFor(data, 'a').draft, 'edited');
  assert.equal(entryFor(data, 'b').draft, 'from tab 2');
});

test('blocked storage does not throw', () => {
  const blocked: KeyValueStore = {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    },
  };
  assert.deepEqual(loadCompose(blocked), {});
  assert.equal(entryFor(updateCompose(blocked, (d) => withDraft(d, 'a', 'x', 1)), 'a').draft, 'x');
});

test('a restarted session takes over the draft and history of the old one', () => {
  let data = withSent({}, 'old', 'sent before', 1);
  data = withDraft(data, 'old', 'unsent draft', 2);
  data = withMoved(data, 'old', 'new', 3);
  assert.deepEqual(entryFor(data, 'new'), { draft: 'unsent draft', history: [{ text: 'sent before' }], touched: 3 });
  assert.equal(data['old'], undefined);
  assert.equal(withMoved(data, 'missing', 'x', 4), data, 'nothing to move');
});

test('a draft that is already in the history is not flagged again or listed twice', () => {
  let data = withSent({}, 'a', 'sent once', 1);
  data = withKept(data, 'a', 'sent once', 'draft', 2);
  assert.deepEqual(entryFor(data, 'a').history, [{ text: 'sent once' }]);
  data = withKept(data, 'a', 'never sent', 'draft', 3);
  data = withKept(data, 'a', 'never sent', 'draft', 4);
  assert.deepEqual(entryFor(data, 'a').history, [{ text: 'never sent', note: 'draft' }, { text: 'sent once' }]);
});

test('picking a kept entry back into the box takes it out of the history; sent entries stay', () => {
  let data = withSent({}, 'a', 'sent', 1);
  data = withKept(data, 'a', 'my draft', 'draft', 2);
  data = withKept(data, 'a', 'lost one', 'unsent', 3);
  data = withTaken(data, 'a', 'my draft', 4);
  data = withTaken(data, 'a', 'sent', 5);
  assert.deepEqual(entryFor(data, 'a').history, [{ text: 'lost one', note: 'unsent' }, { text: 'sent' }]);
});
