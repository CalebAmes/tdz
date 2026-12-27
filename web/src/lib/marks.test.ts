import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findWords, markPieces, searchWords } from './marks.ts';

/** Pieces as one string with the marked ones in [brackets]. */
const show = (text: string, marks: [number, number][]) =>
  markPieces(text, marks)
    .map((p) => (p.marked ? '[' + p.text + ']' : p.text))
    .join('');

test('a snippet is cut along the marks', () => {
  assert.equal(show('how to deploy the app', [[7, 13]]), 'how to [deploy] the app');
  assert.equal(show('deploy, then deploy', [[0, 6], [13, 19]]), '[deploy], then [deploy]');
  assert.deepEqual(markPieces('plain', []), [{ text: 'plain', marked: false }]);
  assert.deepEqual(markPieces('', [[0, 3]]), []);
});

test('unsorted, overlapping, touching and out-of-range marks still give the whole text once', () => {
  assert.equal(show('abcdefgh', [[4, 6], [0, 2]]), '[ab]cd[ef]gh');
  assert.equal(show('abcdefgh', [[1, 4], [2, 6]]), 'a[bcdef]gh');
  assert.equal(show('abcdefgh', [[1, 3], [3, 5]]), 'a[bcde]fgh');
  assert.equal(show('abcdefgh', [[2, 6], [3, 4]]), 'ab[cdef]gh');
  assert.equal(show('abc', [[-5, 1], [2, 99], [7, 9], [2, 2], [3, 1]]), '[a]b[c]');
  assert.equal(show('abc', [[Number.NaN, 2], [0.9, 2.2]]), '[ab]c');
  for (const marks of [[[4, 6], [0, 2]], [[1, 4], [2, 6]], [[-5, 1], [2, 99]]] as [number, number][][]) {
    assert.equal(markPieces('abcdefgh', marks).map((p) => p.text).join(''), 'abcdefgh');
  }
});

test('searchWords: lower case, no blanks, no repeats', () => {
  assert.deepEqual(searchWords('  Deploy the  DEPLOY thing '), ['deploy', 'the', 'thing']);
  assert.deepEqual(searchWords('   '), []);
});

test('findWords finds every occurrence, whatever the case', () => {
  assert.deepEqual(findWords('Deploy, then deploy; never DEPLOYING at night', ['deploy', 'night']), [[0, 6], [13, 19], [27, 33], [40, 45]]);
  assert.deepEqual(findWords('aaaa', ['aa']), [[0, 2], [2, 4]]);
  assert.deepEqual(findWords('nothing here', ['deploy', '']), []);
});
