import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  absolutePath,
  archiveDocPath,
  archiveEditPath,
  archiveSourcePath,
  docPathFromSplat,
  extOf,
  kindOfPath,
  moveTargetPath,
  newDocContent,
  newDocPath,
  normalizePath,
  parseTags,
  rawUrl,
  resolveLink,
  titleFromName,
} from './kb.ts';

test('addresses: every segment is escaped, slashes stay', () => {
  assert.equal(archiveSourcePath('ab12'), '/archive/ab12');
  assert.equal(archiveSourcePath('ab12', { q: 'roll back' }), '/archive/ab12?q=roll%20back');
  assert.equal(archiveSourcePath('ab12', { q: '' }), '/archive/ab12');
  assert.equal(archiveDocPath('ab12', 'how to/deploy #1.md'), '/archive/ab12/how%20to/deploy%20%231.md');
  assert.equal(archiveDocPath('ab12', 'a.md', { q: 'roll back', hash: 'rollback' }), '/archive/ab12/a.md?q=roll%20back#rollback');
  assert.equal(archiveEditPath('ab12', 'how to/a?.md'), '/archive/edit/ab12/how%20to/a%3F.md');
  assert.equal(rawUrl('ab12', 'img/50%.png'), '/kb/ab12/img/50%25.png');
  assert.equal(absolutePath('/Users/kai/agents/kb/', 'howto/deploy.md'), '/Users/kai/agents/kb/howto/deploy.md');
});

test('normalizePath resolves dots and refuses to climb out', () => {
  assert.equal(normalizePath('a/./b/../c.md'), 'a/c.md');
  assert.equal(normalizePath('/a//b/'), 'a/b');
  assert.equal(normalizePath('../secret'), null);
  assert.equal(normalizePath('a/../../b'), null);
  assert.equal(normalizePath(''), null);
  assert.equal(normalizePath('./'), null);
});

test('docPathFromSplat takes clean paths only', () => {
  assert.equal(docPathFromSplat('howto/deploy.md'), 'howto/deploy.md');
  assert.equal(docPathFromSplat('howto/deploy.md/'), 'howto/deploy.md');
  assert.equal(docPathFromSplat(undefined), null);
  assert.equal(docPathFromSplat(''), null);
  assert.equal(docPathFromSplat('a/../b.md'), null);
  assert.equal(docPathFromSplat('../b.md'), null);
  assert.equal(docPathFromSplat('a//b.md'), null);
});

test('extensions and kinds', () => {
  assert.equal(extOf('a/b.MD'), 'md');
  assert.equal(extOf('a.b/c'), '');
  assert.equal(extOf('.hidden'), '');
  assert.equal(kindOfPath('x.markdown'), 'markdown');
  assert.equal(kindOfPath('x.HTM'), 'html');
  assert.equal(kindOfPath('x.txt'), 'text');
  for (const data of ['a.json', 'a.yaml', 'a.yml', 'a.toml', 'a.csv', 'a.log']) assert.equal(kindOfPath(data), 'text', data);
  assert.equal(kindOfPath('img/x.jpeg'), 'image');
  assert.equal(kindOfPath('x.pdf'), 'other');
  assert.equal(kindOfPath('Makefile'), 'other');
});

test('resolveLink: relative links are taken from the document\'s folder', () => {
  assert.deepEqual(resolveLink('index.md', 'howto/deploy.md'), { kind: 'doc', path: 'howto/deploy.md', hash: '' });
  assert.deepEqual(resolveLink('howto/deploy.md', '../index.md#conventions'), { kind: 'doc', path: 'index.md', hash: 'conventions' });
  assert.deepEqual(resolveLink('howto/deploy.md', './rollback.md'), { kind: 'doc', path: 'howto/rollback.md', hash: '' });
  assert.deepEqual(resolveLink('howto/deploy.md', 'img/a%20b.png?raw=1'), { kind: 'doc', path: 'howto/img/a b.png', hash: '' });
  // a leading slash is the top of the knowledge base, never the server's root
  assert.deepEqual(resolveLink('howto/deploy.md', '/img/diagram.png'), { kind: 'doc', path: 'img/diagram.png', hash: '' });
  // a stray percent sign is a file name, not an error
  assert.deepEqual(resolveLink('a.md', '100%.md'), { kind: 'doc', path: '100%.md', hash: '' });
});

test('resolveLink: anchors, outside links, and what is not followed', () => {
  assert.deepEqual(resolveLink('a.md', '#roll-back'), { kind: 'anchor', hash: 'roll-back' });
  assert.deepEqual(resolveLink('a.md', '#%E6%89%8B%E9%A0%86'), { kind: 'anchor', hash: '手順' });
  assert.deepEqual(resolveLink('a.md', 'https://example.com/x?y#z'), { kind: 'external', url: 'https://example.com/x?y#z' });
  assert.deepEqual(resolveLink('a.md', 'HTTP://example.com'), { kind: 'external', url: 'HTTP://example.com' });
  assert.deepEqual(resolveLink('a.md', 'mailto:kai@example.com'), { kind: 'external', url: 'mailto:kai@example.com' });
  assert.deepEqual(resolveLink('a.md', '//example.com/x'), { kind: 'external', url: 'https://example.com/x' });
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,<script>1</script>', 'vbscript:x', 'file:///etc/passwd', 'blob:x']) {
    assert.deepEqual(resolveLink('a.md', bad), { kind: 'none' }, bad);
  }
  // out of the knowledge base
  assert.deepEqual(resolveLink('a.md', '../../.ssh/id_rsa'), { kind: 'none' });
  assert.deepEqual(resolveLink('howto/deploy.md', '../../x.md'), { kind: 'none' });
  assert.deepEqual(resolveLink('a.md', '%2e%2e/x.md'), { kind: 'none' });
  assert.deepEqual(resolveLink('a.md', '..\\x.md'), { kind: 'none' });
  assert.deepEqual(resolveLink('a.md', ''), { kind: 'none' });
  assert.deepEqual(resolveLink('a.md', '?x=1'), { kind: 'none' });
});

test('newDocPath: .md by default, folders allowed, odd names refused', () => {
  assert.deepEqual(newDocPath('', 'deploy'), { ok: true, path: 'deploy.md' });
  assert.deepEqual(newDocPath('howto', ' roll back.md '), { ok: true, path: 'howto/roll back.md' });
  assert.deepEqual(newDocPath('', 'howto/new/page.html'), { ok: true, path: 'howto/new/page.html' });
  assert.deepEqual(newDocPath('', 'notes.TXT'), { ok: true, path: 'notes.TXT' });
  assert.deepEqual(newDocPath('', 'v1.2-notes.md'), { ok: true, path: 'v1.2-notes.md' });
  for (const bad of ['', '   ', 'howto/', 'x.pdf', 'x.png', 'data.json', 'run.log', '../x', 'a/../b', '.hidden.md', 'a//b', 'a\\b', 'a:b', 'a\u0000b', 'x'.repeat(130)]) {
    assert.equal(newDocPath('', bad).ok, false, JSON.stringify(bad));
  }
});

test('moveTargetPath keeps the extension as typed', () => {
  assert.deepEqual(moveTargetPath('img/new name.png'), { ok: true, path: 'img/new name.png' });
  assert.deepEqual(moveTargetPath('/howto/deploy.md'), { ok: true, path: 'howto/deploy.md' });
  assert.equal(moveTargetPath('../deploy.md').ok, false);
  assert.equal(moveTargetPath('howto/').ok, false);
  assert.equal(moveTargetPath('').ok, false);
});

test('a new document starts with its title', () => {
  assert.equal(titleFromName('howto/deploy-notes_v2.md'), 'Deploy notes v2');
  assert.equal(titleFromName('README'), 'README');
  assert.equal(newDocContent('a/deploy-notes.md', { title: '', tags: [], frontMatter: false }), '# Deploy notes\n\n');
  assert.equal(
    newDocContent('x.md', { title: 'Deploy: the "safe" way', tags: ['ops', 'howto'], frontMatter: true }),
    '---\ntitle: "Deploy: the \\"safe\\" way"\ntags: [ops, howto]\n---\n\n# Deploy: the "safe" way\n\n',
  );
  assert.match(newDocContent('x.html', { title: 'A <b> & c', tags: [], frontMatter: true }), /<title>A &lt;b> &amp; c<\/title>/);
  assert.equal(newDocContent('x.txt', { title: 'T', tags: [], frontMatter: true }), '');
});

test('parseTags', () => {
  assert.deepEqual(parseTags(' ops, how-to  #deploy,ops '), ['ops', 'how-to', 'deploy']);
  assert.deepEqual(parseTags('[a] "b"'), ['a', 'b']);
  assert.deepEqual(parseTags(''), []);
});
