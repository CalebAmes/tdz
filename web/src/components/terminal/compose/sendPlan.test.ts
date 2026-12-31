import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SUBMIT_DELAY_MS, cleanMessage, isShortAnswer, planPaste, planSend } from './sendPlan.ts';

const bracketed = { bracketedPaste: true, submit: true };
const enterAfterPaste = { delayMs: SUBMIT_DELAY_MS, data: '\r', guard: true };

test('short answers ("n", "3", "y", "no", "a") are typed as keys, and their Enter is not guarded', () => {
  for (const key of ['n', '3', 'y', 'no', 'a', 'yes']) {
    assert.deepEqual(planSend(key, bracketed), [
      { delayMs: 0, data: key },
      { delayMs: SUBMIT_DELAY_MS, data: '\r' },
    ]);
  }
});

test('what counts as a short answer', () => {
  assert.equal(isShortAnswer('n'), true);
  assert.equal(isShortAnswer('abc'), true);
  assert.equal(isShortAnswer('abcd'), false, 'four characters is a word, not an answer');
  assert.equal(isShortAnswer('a b'), false, 'whitespace');
  assert.equal(isShortAnswer('a\nb'), false);
  assert.equal(isShortAnswer(''), false);
});

test('everything else is pasted in brackets, then a guarded Enter after a pause', () => {
  assert.deepEqual(planSend('another question about it', bracketed), [{ delayMs: 0, data: '\x1b[200~another question about it\x1b[201~' }, enterAfterPaste]);
  assert.deepEqual(planSend('line one\nline two\r\nline three', bracketed), [
    { delayMs: 0, data: '\x1b[200~line one\rline two\rline three\x1b[201~' },
    enterAfterPaste,
  ]);
});

test('a long single line is one paste', () => {
  const line = 'word '.repeat(400).trim();
  assert.deepEqual(planSend(line, bracketed), [{ delayMs: 0, data: '\x1b[200~' + line + '\x1b[201~' }, enterAfterPaste]);
});

test('without bracketed paste the text goes raw (each line break an Enter, as in a terminal paste)', () => {
  assert.deepEqual(planSend('ls -la\npwd', { bracketedPaste: false, submit: true }), [{ delayMs: 0, data: 'ls -la\rpwd' }, enterAfterPaste]);
});

test('insert only: no Enter', () => {
  assert.deepEqual(planSend('draft for later', { bracketedPaste: true, submit: false }), [{ delayMs: 0, data: '\x1b[200~draft for later\x1b[201~' }]);
  assert.deepEqual(planSend('y', { bracketedPaste: true, submit: false }), [{ delayMs: 0, data: 'y' }]);
});

test('an empty message just presses Enter, at once and unguarded (like the ⏎ key); insert-only of nothing sends nothing', () => {
  assert.deepEqual(planSend('', bracketed), [{ delayMs: 0, data: '\r' }]);
  assert.deepEqual(planSend('  \n\n', bracketed), [{ delayMs: 0, data: '\r' }]);
  assert.deepEqual(planSend('', { bracketedPaste: true, submit: false }), []);
});

test('trailing blank lines do not stop a short answer from being one', () => {
  assert.deepEqual(planSend('n\n\n', bracketed)[0], { delayMs: 0, data: 'n' });
});

test('escape and other control characters are dropped, typed or pasted', () => {
  assert.equal(cleanMessage('a\x1b[201~b\x07c\x9bd'), 'a[201~bcd');
  assert.equal(planSend('x\x1b[Ay z', bracketed)[0]?.data, '\x1b[200~x[Ay z\x1b[201~');
  assert.equal(planSend('\x1bn', bracketed)[0]?.data, 'n');
  assert.equal(cleanMessage('keep\ttabs\nand lines\n\n  '), 'keep\ttabs\nand lines');
  assert.equal(cleanMessage('  leading spaces stay'), '  leading spaces stay');
});

test('the Paste key: a paste and no Enter, whatever is copied', () => {
  assert.deepEqual(planPaste('git status\n', true), [{ delayMs: 0, data: '\x1b[200~git status\x1b[201~' }]);
  assert.deepEqual(planPaste('git status\n', false), [{ delayMs: 0, data: 'git status' }], 'the line break at the end is not an Enter');
  assert.deepEqual(planPaste('y', true), [{ delayMs: 0, data: '\x1b[200~y\x1b[201~' }], 'also a short one is a paste, not a key');
  assert.deepEqual(planPaste('one\r\ntwo\n\n', true), [{ delayMs: 0, data: '\x1b[200~one\rtwo\x1b[201~' }]);
  assert.deepEqual(planPaste('a\x1b[201~\rrm x', true), [{ delayMs: 0, data: '\x1b[200~a[201~\rrm x\x1b[201~' }], 'the text cannot end the paste itself');
  assert.deepEqual(planPaste(' \n', true), []);
});

test('the Paste key: several lines are not sent to a program that would run them', () => {
  for (const text of ['one\ntwo', 'one\rtwo', 'one\r\ntwo\n']) assert.equal(planPaste(text, false), null);
});
