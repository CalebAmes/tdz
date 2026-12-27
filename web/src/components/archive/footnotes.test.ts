import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Marked } from 'marked';
import { footnoteExtension } from './footnotes.ts';

function parse(text: string) {
  const marked = new Marked({ gfm: true, async: false });
  const footnotes = footnoteExtension();
  marked.use(footnotes.extension);
  const found = footnotes.begin();
  const html = marked.parse(text, { async: false });
  return { html, order: found.order, notes: Object.fromEntries(found.notes) };
}

test('references are numbered in the order of the text; definitions leave the text', () => {
  const doc = parse('First[^b] and second[^a], and the first again[^b].\n\n[^a]: Note **A**.\n[^b]: Note B.\n\nAfter.\n');
  assert.deepEqual(doc.order, ['b', 'a']);
  assert.deepEqual(doc.notes, { a: 'Note <strong>A</strong>.', b: 'Note B.' });
  assert.equal((doc.html.match(/href="#fn-ref-1"/g) ?? []).length, 2);
  assert.equal((doc.html.match(/href="#fn-ref-2"/g) ?? []).length, 1);
  assert.ok(!doc.html.includes('Note B'), doc.html);
  assert.match(doc.html, /<p>After\.<\/p>/);
});

test('a definition right under a paragraph, and one that runs over indented lines', () => {
  const doc = parse('Text[^1].\n[^1]: The note\n    goes on here.\nNext paragraph.\n');
  assert.deepEqual(doc.notes, { '1': 'The note goes on here.' });
  assert.match(doc.html, /<p>Text<sup class="kb-fnref"><a href="#fn-ref-1">\[\^1\]<\/a><\/sup>\.<\/p>/);
  assert.match(doc.html, /Next paragraph\./);
});

test('code is left alone, and the first definition of a label wins', () => {
  const tick = String.fromCharCode(96);
  const fence = tick.repeat(3);
  const doc = parse('Inline ' + tick + 'x[^1]' + tick + ' and a block:\n\n' + fence + '\n[^1]: not a note\ny[^2]\n' + fence + '\n\n[^1]: real\n[^1]: again\n');
  assert.deepEqual(doc.order, []);
  assert.deepEqual(doc.notes, { '1': 'real' });
  assert.ok(doc.html.includes('[^1]: not a note'), doc.html);
});

test('a reference without a note keeps what was written, escaped', () => {
  const doc = parse('See[^<b>"x"].\n');
  assert.deepEqual(doc.order, ['<b>"x"']);
  assert.deepEqual(doc.notes, {});
  assert.ok(doc.html.includes('[^&lt;b&gt;&quot;x&quot;]'), doc.html);
  assert.ok(!doc.html.includes('<b>"x"'), doc.html);
});

test('each document starts a new collection', () => {
  const marked = new Marked({ gfm: true, async: false });
  const footnotes = footnoteExtension();
  marked.use(footnotes.extension);
  const first = footnotes.begin();
  marked.parse('a[^1]\n\n[^1]: one\n', { async: false });
  const second = footnotes.begin();
  marked.parse('b[^2]\n', { async: false });
  assert.deepEqual(first.order, ['1']);
  assert.deepEqual(second.order, ['2']);
  assert.equal(second.notes.size, 0);
});
