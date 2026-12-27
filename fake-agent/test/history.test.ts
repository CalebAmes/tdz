import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Session } from '../src/history.ts';
import { History, sessionTitle } from '../src/history.ts';
import { cli, tempDir } from './helpers.ts';

function savedSessions(home: string, flavor: string): Session[] {
  const dir = join(home, 'sessions', flavor);
  return readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as Session);
}

test('a saved session loads back unchanged', () => {
  const history = new History(tempDir('home'));
  const session = history.create('claude', '/srv/project', 'fake-model');
  session.turns.push({
    prompt: 'hello\nthere',
    at: new Date().toISOString(),
    outcome: 'done',
    steps: [
      { kind: 'tool', call: { tool: 'read', target: 'src/a.ts', summary: 'Read 3 lines', output: [], needsPermission: false } },
      { kind: 'text', blocks: [{ kind: 'para', text: 'Neon.' }, { kind: 'list', items: ['one', 'two'] }] },
    ],
  });
  history.save(session);
  assert.deepEqual(history.load('claude', session.id), session);
  assert.equal(sessionTitle(session), 'hello there');
});

test('sessions are kept apart by flavour and listed newest first', async () => {
  const history = new History(tempDir('home'));
  const old = history.create('codex', '/a', 'm');
  history.save(old);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const recent = history.create('codex', '/b', 'm');
  history.save(recent);
  assert.deepEqual(history.list('codex').map((session) => session.id), [recent.id, old.id]);
  assert.deepEqual(history.list('claude'), []);
  assert.equal(history.load('claude', old.id), null);
});

test('"latest" is the newest session of that folder', async () => {
  const history = new History(tempDir('home'));
  const here = history.create('opencode', '/here', 'm');
  history.save(here);
  await new Promise((resolve) => setTimeout(resolve, 5));
  history.save(history.create('opencode', '/elsewhere', 'm'));
  assert.equal(history.latest('opencode', '/here')?.id, here.id);
  assert.equal(history.latest('opencode', '/nowhere'), null);
});

test('ids that could point outside the sessions folder are refused', () => {
  const history = new History(tempDir('home'));
  assert.equal(history.load('claude', '../../etc/passwd'), null);
  assert.equal(history.load('claude', ''), null);
});

test('session ids look like the real tools', () => {
  const history = new History(tempDir('home'));
  assert.match(history.create('claude', '/', 'm').id, /^[0-9a-f-]{36}$/);
  assert.match(history.create('codex', '/', 'm').id, /^[0-9a-f-]{36}$/);
  assert.match(history.create('opencode', '/', 'm').id, /^ses_[0-9a-f]{16}$/);
});

test('claude: a run is saved, --continue and --resume <id> add to it', async () => {
  const home = tempDir('home');
  const cwd = tempDir('cwd');
  const first = await cli('claude', ['-p', 'first question'], { home, cwd });
  assert.equal(first.code, 0);
  const [saved] = savedSessions(home, 'claude');
  assert.ok(saved);
  assert.deepEqual([saved.flavor, saved.cwd.endsWith(cwd.split('/').pop() ?? ''), saved.turns.length], ['claude', true, 1]);
  assert.equal(saved.turns[0]?.prompt, 'first question');
  assert.ok(first.stdout.includes(saved.turns[0]?.steps.flatMap((step) => (step.kind === 'text' ? step.blocks : [])).find((block) => block.kind === 'para')?.text ?? '?'));

  assert.equal((await cli('claude', ['-p', '-c', 'second question'], { home, cwd })).code, 0);
  assert.equal((await cli('claude', ['-p', '-r', saved.id, 'third question'], { home, cwd: tempDir('other') })).code, 0);
  const sessions = savedSessions(home, 'claude');
  assert.equal(sessions.length, 1);
  assert.deepEqual(sessions[0]?.turns.map((turn) => turn.prompt), ['first question', 'second question', 'third question']);
});

test('opencode: run -c and run -s <id> continue a session', async () => {
  const home = tempDir('home');
  const cwd = tempDir('cwd');
  await cli('opencode', ['run', 'first'], { home, cwd });
  await cli('opencode', ['run', '-c', 'second'], { home, cwd });
  const [saved] = savedSessions(home, 'opencode');
  assert.ok(saved);
  await cli('opencode', ['run', '-s', saved.id, 'third'], { home, cwd });
  assert.deepEqual(savedSessions(home, 'opencode')[0]?.turns.map((turn) => turn.prompt), ['first', 'second', 'third']);
});

test('continuing without anything to continue fails with exit code 1', async () => {
  const home = tempDir('home');
  const none = await cli('claude', ['-p', '-c', 'hello'], { home });
  assert.equal(none.code, 1);
  assert.match(none.stderr, /No conversation found to continue/);
  const unknown = await cli('opencode', ['run', '-s', 'ses_missing', 'hello'], { home });
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /No conversation found with session ID: ses_missing/);
});

test('--continue only sees sessions of the same folder', async () => {
  const home = tempDir('home');
  await cli('claude', ['-p', 'in one folder'], { home, cwd: tempDir('one') });
  assert.equal((await cli('claude', ['-p', '-c', 'in another'], { home, cwd: tempDir('two') })).code, 1);
});
