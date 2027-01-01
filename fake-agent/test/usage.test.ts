import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sceneIn } from '../src/usage.ts';
import { cli, tempDir } from './helpers.ts';

const CLAUDE = ['-p', '/usage', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--safe-mode'];
const READ = [{ id: 1, method: 'initialize', params: {} }, { method: 'initialized' }, { id: 2, method: 'account/rateLimits/read' }].map((m) => JSON.stringify(m) + '\n').join('');
const lines = (text: string) => text.trim().split('\n').map((line) => JSON.parse(line));

test('the scene is one word for both tools, or one each', () => {
  assert.equal(sceneIn('high', 'claude'), 'high');
  assert.equal(sceneIn('claude=high, codex=hang\n', 'codex'), 'hang');
  assert.equal(sceneIn('past,codex=none', 'claude'), 'past');
  for (const text of ['', 'nonsense', 'codex=high']) assert.equal(sceneIn(text, 'claude'), 'normal');
});

test('claude -p "/usage" puts the report on an assistant message', async () => {
  const result = await cli('claude', CLAUDE);
  assert.equal(result.code, 0, result.stderr);
  const [init, answer, end] = lines(result.stdout);
  assert.deepEqual([init.type, answer.type, end.type], ['system', 'assistant', 'result']);
  assert.deepEqual(answer.usage_report.rate_limits.limits.map((l: { kind: string }) => l.kind), ['session', 'weekly_all', 'weekly_scoped']);
  assert.match((await cli('claude', ['-p', '/usage'])).stdout, /Made-up usage/);
});

test('signed out, claude says so and has no report', async () => {
  const result = await cli('claude', CLAUDE, { env: { FAKE_AGENT_USAGE: 'signed-out' } });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /Not logged in/);
  assert.ok(!result.stdout.includes('usage_report'));
});

test('codex app-server answers after the handshake and ends with its input', async () => {
  const result = await cli('codex', ['app-server'], { stdin: READ });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(lines(result.stdout)[1].result.rateLimits.primary.windowDurationMins, 300);
  const early = await cli('codex', ['app-server'], { stdin: '{"id":7,"method":"account/rateLimits/read"}\n' });
  assert.equal(lines(early.stdout)[0].error.message, 'Not initialized');
});

test('the file in the state folder picks the scene when the variable does not', async () => {
  const home = tempDir('home');
  writeFileSync(join(home, 'usage'), 'codex=api-key\n');
  const result = await cli('codex', ['app-server'], { stdin: READ, home });
  assert.match(lines(result.stdout)[1].error.message, /chatgpt authentication required/);
});

test('a config folder has a sign-in and limits of its own', async () => {
  const folder = tempDir('config');
  const env = { CLAUDE_CONFIG_DIR: folder };
  const percents = async (more: Record<string, string>) => {
    const { stdout } = await cli('claude', CLAUDE, { env: more });
    return lines(stdout)[1].usage_report?.rate_limits.limits.map((l: { percent: number }) => l.percent);
  };
  assert.match((await cli('claude', CLAUDE, { env })).stdout, /Not logged in/);
  // left without an answer, or with a wrong one: as before
  assert.equal((await cli('claude', ['auth', 'login'], { env })).code, 1);
  assert.equal((await cli('claude', ['auth', 'login'], { env, stdin: 'no\n' })).code, 1);
  assert.equal(await percents(env), undefined);
  const done = await cli('claude', ['auth', 'login'], { env, stdin: 'code\n' });
  assert.deepEqual([done.code, /Login successful/.test(done.stdout)], [0, true], done.stderr);
  assert.notDeepEqual(await percents(env), await percents({}));
  writeFileSync(join(folder, 'usage'), 'high');
  assert.equal((await percents(env))[0], 97);
});
