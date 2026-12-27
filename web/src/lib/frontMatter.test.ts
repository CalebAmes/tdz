import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitFrontMatter } from './frontMatter.ts';
import { newDocContent } from './kb.ts';

test('title and tags are taken out of the text', () => {
  const doc = splitFrontMatter('---\ntitle: Field manual\ntags: [index, start-here]\n---\n\n# Field manual\n\nText.\n');
  assert.deepEqual(doc.meta, { title: 'Field manual', tags: ['index', 'start-here'], other: [] });
  assert.equal(doc.body, '# Field manual\n\nText.\n');
});

test('tags as a list, quoted values, other keys, Windows line ends', () => {
  const doc = splitFrontMatter('---\r\ntitle: "Neon: market notes"\r\ntags:\r\n  - market\r\n  - \'neon\'\r\nowner: neon\r\n# a comment\r\ndate: 2026-12-01\r\nnested:\r\n  deep: 1\r\n---\r\nBody');
  assert.deepEqual(doc.meta, {
    title: 'Neon: market notes',
    tags: ['market', 'neon'],
    other: [
      { key: 'owner', value: 'neon' },
      { key: 'date', value: '2026-12-01' },
    ],
  });
  assert.equal(doc.body, 'Body');
});

test('tags written as one comma line; "keywords" counts too', () => {
  assert.deepEqual(splitFrontMatter('---\ntags: a, b c, d\n---\nx').meta?.tags, ['a', 'b c', 'd']);
  assert.deepEqual(splitFrontMatter('---\nkeywords: [x]\n---\nx').meta?.tags, ['x']);
});

test('no front matter: the text comes back untouched', () => {
  for (const text of ['# Just a heading\n', '', 'text\n---\ntitle: no\n---\n', '---\nnever closed\ntitle: x\n', ' ---\ntitle: x\n---\n', '----\ntitle: x\n----\n']) {
    assert.deepEqual(splitFrontMatter(text), { meta: null, body: text }, JSON.stringify(text));
  }
});

test('an empty block, a byte-order mark, and a block with nothing after it', () => {
  assert.deepEqual(splitFrontMatter('---\n---\nBody'), { meta: { title: null, tags: [], other: [] }, body: 'Body' });
  assert.equal(splitFrontMatter('\uFEFF---\ntitle: T\n---\nBody').meta?.title, 'T');
  assert.deepEqual(splitFrontMatter('---\ntitle: T\n---'), { meta: { title: 'T', tags: [], other: [] }, body: '' });
  assert.deepEqual(splitFrontMatter('---\ntitle: T\n...\nBody').body, 'Body');
});

test('a rule later in the text does not end the block early, and is not eaten', () => {
  const doc = splitFrontMatter('---\ntitle: T\n---\nOne\n\n---\n\nTwo\n');
  assert.equal(doc.body, 'One\n\n---\n\nTwo\n');
});

test('what the new-document template writes is read back the same', () => {
  const doc = splitFrontMatter(newDocContent('x.md', { title: 'Deploy: the "safe" way', tags: ['ops', 'howto'], frontMatter: true }));
  assert.deepEqual(doc.meta, { title: 'Deploy: the "safe" way', tags: ['ops', 'howto'], other: [] });
  assert.equal(doc.body, '# Deploy: the "safe" way\n\n');
});
