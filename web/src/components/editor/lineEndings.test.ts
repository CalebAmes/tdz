import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLineEnding, fromEditorText, toEditorText } from './lineEndings.ts';

test('detection: LF, CRLF, and what cannot round-trip', () => {
  assert.equal(detectLineEnding(''), 'lf');
  assert.equal(detectLineEnding('one line, no break'), 'lf');
  assert.equal(detectLineEnding('a\nb\n'), 'lf');
  assert.equal(detectLineEnding('a\r\nb\r\n'), 'crlf');
  assert.equal(detectLineEnding('a\r\nb'), 'crlf', 'no final newline is still CRLF');
  assert.equal(detectLineEnding('a\r\n\r\nb\r\n'), 'crlf', 'blank lines');
  assert.equal(detectLineEnding('a\r\nb\nc\r\n'), 'mixed');
  assert.equal(detectLineEnding('a\nb\r\n'), 'mixed');
  assert.equal(detectLineEnding('a\rb\rc'), 'mixed', 'lone carriage returns (the editor would turn them into line breaks)');
  assert.equal(detectLineEnding('a\r\nb\rc\r\n'), 'mixed');
  assert.equal(detectLineEnding('a\n\rb'), 'mixed', '"\\n\\r" is an LF and a lone CR, not a CRLF');
  assert.equal(detectLineEnding('a\r\r\nb'), 'mixed', 'a CR before a CRLF is a lone CR');
});

test('the editor text is LF throughout, as CodeMirror would make it', () => {
  assert.equal(toEditorText('a\r\nb\rc\nd'), 'a\nb\nc\nd');
  assert.equal(toEditorText('a\r\r\nb'), 'a\n\nb');
  assert.equal(toEditorText('plain'), 'plain');
});

test('LF and CRLF files come back byte for byte; the BOM and a missing final newline are kept', () => {
  for (const original of ['', 'x', 'a\nb\n', 'a\nb', '\uFEFF# bom\r\nno final newline', '# crlf agent\r\n\r\nline two\r\nline three\r\n', '\r\n\r\n']) {
    assert.equal(fromEditorText(toEditorText(original), detectLineEnding(original)), original, JSON.stringify(original));
  }
});

test('an edit in a CRLF file changes only that line; lines typed or pasted with LF get the file\'s ending', () => {
  const original = 'one\r\ntwo\r\nthree\r\n';
  const edited = toEditorText(original).replace('two', 'twoX\npasted');
  assert.equal(fromEditorText(edited, detectLineEnding(original)), 'one\r\ntwoX\r\npasted\r\nthree\r\n');
});

test('a mixed file is written with LF throughout', () => {
  const original = 'a\r\nb\nc\rd';
  assert.equal(fromEditorText(toEditorText(original), detectLineEnding(original)), 'a\nb\nc\nd');
});
