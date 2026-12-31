import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OFFER_MAX, readOffer } from './clipboardOffer.ts';

const base64 = (text: string) => Buffer.from(text).toString('base64');

test('a text offered for the clipboard, as tmux and vim write it', () => {
  assert.deepEqual(readOffer(';' + base64('hello')), { text: 'hello' });
  assert.deepEqual(readOffer('c;' + base64('hello')), { text: 'hello' });
  assert.deepEqual(readOffer('c;' + base64('zwei Zeilen\nüber 漢字 👍')), { text: 'zwei Zeilen\nüber 漢字 👍' });
});

test('asking what is on the clipboard is not an offer', () => {
  assert.equal(readOffer('c;?'), null);
  assert.equal(readOffer(';?'), null);
});

test('what cannot be taken: another selection, nothing, not base64, too long', () => {
  assert.equal(readOffer('p;' + base64('hello')), null);
  assert.equal(readOffer('c;'), null);
  assert.equal(readOffer('c'), null);
  assert.equal(readOffer('c;%%%'), null);
  assert.equal(readOffer('c;' + 'A'.repeat(OFFER_MAX + 4)), 'too long');
});
