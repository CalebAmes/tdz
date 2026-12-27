import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answer, createRng, longAnswer, sentence, unicodeBlocks, wideBlocks } from '../src/ipsum.ts';
import { blocksToMarkdown, countWords } from '../src/render.ts';
import { stringWidth } from '../src/term.ts';

test('the same seed gives the same text', () => {
  const a = createRng('tokyo');
  const b = createRng('tokyo');
  for (let i = 0; i < 20; i++) assert.equal(sentence(a), sentence(b));
  assert.deepEqual(answer(createRng('tokyo')), answer(createRng('tokyo')));
});

test('different seeds give different text', () => {
  assert.notEqual(blocksToMarkdown(answer(createRng('one'))), blocksToMarkdown(answer(createRng('two'))));
});

test('without a seed the text varies', () => {
  const texts = new Set(Array.from({ length: 5 }, () => blocksToMarkdown(longAnswer(createRng(), 50))));
  assert.ok(texts.size > 1);
});

test('a seeded generator stays between 0 and 1', () => {
  const rng = createRng('range');
  for (let i = 0; i < 1000; i++) {
    const n = rng();
    assert.ok(n >= 0 && n < 1);
  }
});

test('sentences are themed prose ending in a full stop', () => {
  const rng = createRng('prose');
  for (let i = 0; i < 50; i++) assert.match(sentence(rng), /^[A-Z].+\.$/);
});

test('a long answer has at least the words asked for', () => {
  assert.ok(countWords(longAnswer(createRng('long'), 2000)) >= 2000);
});

test('wide output really is wide and has a table', () => {
  const markdown = blocksToMarkdown(wideBlocks(createRng('wide')));
  assert.ok(markdown.split('\n').some((line) => stringWidth(line) > 300));
  assert.match(markdown, /┌─+┬/);
});

test('the lines of the unicode box are equally wide', () => {
  const boxed = unicodeBlocks().find((block) => block.kind === 'pre');
  assert.ok(boxed && boxed.kind === 'pre');
  assert.equal(new Set(boxed.lines.map(stringWidth)).size, 1);
});
