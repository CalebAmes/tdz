import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LineEditor } from '../src/editor.ts';
import type { Key, KeyName } from '../src/term.ts';
import { KeyDecoder, stringWidth, truncate, wrapText } from '../src/term.ts';

const names = (keys: Key[]) => keys.map((key) => (key.text ? key.name + ':' + key.text : key.name));
const key = (name: KeyName, text = ''): Key => ({ name, text });

test('width counts wide characters as two columns and ignores colours', () => {
  assert.equal(stringWidth('abc'), 3);
  assert.equal(stringWidth('日本語'), 6);
  assert.equal(stringWidth('🍜'), 2);
  assert.equal(stringWidth('e\u0301'), 1);
  assert.equal(stringWidth('\x1b[38;5;209mhi\x1b[39m'), 2);
});

test('truncate cuts to the width and keeps colour codes whole', () => {
  assert.equal(truncate('hello world', 8), 'hello w…');
  assert.equal(truncate('short', 8), 'short');
  assert.equal(stringWidth(truncate('日本語日本語', 7)), 7);
  assert.equal(truncate('\x1b[1mhello world\x1b[22m', 6), '\x1b[1mhello…\x1b[0m');
});

test('wrap breaks at spaces, and inside words that are too long', () => {
  assert.deepEqual(wrapText('the quick brown fox', 10), ['the quick', 'brown fox']);
  assert.deepEqual(wrapText('abcdefghij', 4), ['abcd', 'efgh', 'ij']);
  assert.deepEqual(wrapText('one\n\ntwo', 10), ['one', '', 'two']);
  for (const line of wrapText('ネオ東京の夜、雨に濡れたネオンが映る', 9)) assert.ok(stringWidth(line) <= 9);
});

test('keys: text, control keys and arrows', () => {
  const decoder = new KeyDecoder();
  assert.deepEqual(names(decoder.feed('hi\r')), ['text:hi', 'enter']);
  assert.deepEqual(names(decoder.feed('\x1b[A\x1b[B\x1b[C\x1b[D\x1bOA')), ['up', 'down', 'right', 'left', 'up']);
  assert.deepEqual(names(decoder.feed('\x03\x04\x15\x17\x7f\t\x1b[Z\n')), ['ctrl-c', 'ctrl-d', 'ctrl-u', 'ctrl-w', 'backspace', 'tab', 'shift-tab', 'newline']);
  assert.deepEqual(names(decoder.feed('\x1b[3~\x1b[5~\x1b[6~\x1b[1;5C')), ['delete', 'pageup', 'pagedown', 'right']);
  assert.deepEqual(names(decoder.feed('\x1bb\x1bf\x1b\x7f\x1b\r')), ['word-left', 'word-right', 'ctrl-w', 'newline']);
  assert.deepEqual(names(decoder.feed('日本語🍜')), ['text:日本語🍜']);
});

test('keys: a lone ESC is the Esc key only once nothing follows', () => {
  const decoder = new KeyDecoder();
  assert.deepEqual(decoder.feed('\x1b'), []);
  assert.equal(decoder.pending, true);
  assert.deepEqual(names(decoder.flush()), ['esc']);
  assert.deepEqual(decoder.feed('\x1b'), []);
  assert.deepEqual(names(decoder.feed('[A')), ['up']);
  assert.equal(decoder.pending, false);
});

test('keys: a bracketed paste is one key, even when it arrives in pieces', () => {
  const decoder = new KeyDecoder();
  assert.deepEqual(names(decoder.feed('\x1b[200~one\r\ntwo\rthree\x1b[201~x')), ['paste:one\ntwo\nthree', 'text:x']);
  assert.deepEqual(decoder.feed('\x1b[200~first \x03 half\x1b[20'), []);
  assert.equal(decoder.pending, false);
  assert.deepEqual(names(decoder.feed('1~')), ['paste:first \x03 half']);
});

test('keys: unknown sequences such as mouse reports are dropped', () => {
  assert.deepEqual(names(new KeyDecoder().feed('\x1b[<64;10;5Ma\x1b[I\x1b[?1;2cb')), ['text:a', 'text:b']);
});

test('editor: typing, moving and deleting', () => {
  const editor = new LineEditor();
  editor.handle(key('text', 'hello wurld'));
  for (let i = 0; i < 3; i++) editor.handle(key('left'));
  editor.handle(key('backspace'));
  editor.handle(key('text', 'o'));
  assert.equal(editor.text, 'hello world');
  editor.handle(key('ctrl-w'));
  assert.equal(editor.text, 'hello rld');
  editor.handle(key('end'));
  editor.handle(key('ctrl-w'));
  assert.equal(editor.text, 'hello ');
  editor.handle(key('ctrl-u'));
  assert.equal(editor.isEmpty, true);
});

test('editor: jumping by word', () => {
  const editor = new LineEditor();
  editor.handle(key('text', 'one two three'));
  editor.handle(key('word-left'));
  editor.handle(key('word-left'));
  editor.handle(key('text', 'X'));
  assert.equal(editor.text, 'one Xtwo three');
  editor.handle(key('word-right'));
  editor.handle(key('text', 'Y'));
  assert.equal(editor.text, 'one XtwoY three');
});

test('editor: an emoji made of several code points is deleted as one', () => {
  const editor = new LineEditor();
  editor.handle(key('text', 'a👨‍👩‍👧b'));
  editor.handle(key('left'));
  editor.handle(key('backspace'));
  assert.equal(editor.text, 'ab');
});

test('editor: history with up and down keeps the unfinished text', () => {
  const editor = new LineEditor();
  for (const prompt of ['first', 'second']) {
    editor.handle(key('text', prompt));
    assert.equal(editor.submit(), prompt);
  }
  editor.handle(key('text', 'draft'));
  editor.handle(key('up'));
  assert.equal(editor.text, 'second');
  editor.handle(key('up'));
  editor.handle(key('up'));
  assert.equal(editor.text, 'first');
  editor.handle(key('down'));
  editor.handle(key('down'));
  assert.equal(editor.text, 'draft');
});

test('editor: layout wraps at words and follows the cursor', () => {
  const editor = new LineEditor();
  editor.handle(key('text', 'alpha beta gamma'));
  assert.deepEqual(editor.layout(11, 8), { lines: ['alpha beta ', 'gamma'], row: 1, col: 5 });
  editor.handle(key('home'));
  assert.deepEqual(editor.layout(11, 8).row, 0);
  editor.clear();
  editor.handle(key('paste', 'one\ntwo\nthree'));
  assert.deepEqual(editor.layout(20, 8), { lines: ['one', 'two', 'three'], row: 2, col: 5 });
  assert.deepEqual(editor.layout(20, 2), { lines: ['two', 'three'], row: 1, col: 5 });
  editor.clear();
  editor.handle(key('text', '日本語日本語'));
  assert.deepEqual(editor.layout(6, 8), { lines: ['日本語', '日本語', ''], row: 2, col: 0 });
});
