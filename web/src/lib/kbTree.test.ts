import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { KbEntry } from '../../../shared/api.ts';
import { kindOfPath } from './kb.ts';
import { buildTree, foldersAbove, frontPageOf } from './kbTree.ts';
import type { TreeFolder } from './kbTree.ts';

const entry = (path: string): KbEntry => ({ path, kind: kindOfPath(path), title: path, tags: [], size: 1, mtimeMs: 1 });
const entries = (...paths: string[]) => paths.map(entry);

/** The tree as indented lines: easy to read in a failure. */
function outline(folder: TreeFolder, depth = 0): string[] {
  const pad = '  '.repeat(depth);
  return [
    ...folder.folders.flatMap((f) => [pad + f.name + '/ (' + f.total + ')', ...outline(f, depth + 1)]),
    ...folder.files.map((f) => pad + f.path.slice(f.path.lastIndexOf('/') + 1)),
  ];
}

test('folders come from the paths; folders first, front page first, numbers in order', () => {
  const tree = buildTree(entries('report.html', 'index.md', 'howto/deploy.md', 'img/diagram.png', 'howto/10-last.md', 'howto/2-second.md', 'howto/README.md', 'Zeta.md', 'alpha.md', 'howto/deep/er/x.txt'));
  assert.deepEqual(outline(tree), [
    'howto/ (5)',
    '  deep/ (1)',
    '    er/ (1)',
    '      x.txt',
    '  README.md',
    '  2-second.md',
    '  10-last.md',
    '  deploy.md',
    'img/ (1)',
    '  diagram.png',
    'index.md',
    'alpha.md',
    'report.html',
    'Zeta.md',
  ]);
  assert.equal(tree.total, 10);
  assert.equal(tree.folders[0]?.path, 'howto');
  assert.equal(tree.folders[0]?.folders[0]?.folders[0]?.path, 'howto/deep/er');
});

test('an empty knowledge base is an empty top folder', () => {
  assert.deepEqual(buildTree([]), { name: '', path: '', folders: [], files: [], total: 0 });
});

test('the order of the list does not matter, and the list is not changed', () => {
  const list = entries('b/2.md', 'a.md', 'b/1.md');
  const copy = structuredClone(list);
  assert.deepEqual(outline(buildTree(list)), outline(buildTree([...list].reverse())));
  assert.deepEqual(list, copy);
});

test('foldersAbove: the folders that must be open for a file to show', () => {
  assert.deepEqual(foldersAbove('a/b/c.md'), ['a', 'a/b']);
  assert.deepEqual(foldersAbove('c.md'), []);
});

test('the front page is index or README at the top only', () => {
  assert.equal(frontPageOf(entries('howto/index.md', 'README.md', 'a.md'))?.path, 'README.md');
  assert.equal(frontPageOf(entries('readme.md', 'index.md'))?.path, 'index.md');
  assert.equal(frontPageOf(entries('howto/index.md', 'a.md')), undefined);
});
