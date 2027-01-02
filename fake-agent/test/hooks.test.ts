// The stand-ins honour the real tools' launch-time hooks: claude --settings (Notification, Stop,
// UserPromptSubmit) and codex -c notify=[…].

import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { RunOptions } from '../src/args.ts';
import { parseArgs } from '../src/args.ts';
import { claudeHooks, codexHooks, HookRunner, NO_HOOKS } from '../src/hooks.ts';
import { cli, tempDir } from './helpers.ts';

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Waits for a file a hook writes, and returns its text. */
async function written(file: string, timeoutMs = 5000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(file) || readFileSync(file, 'utf8') === '') {
    if (Date.now() > deadline) assert.fail(`the hook never wrote ${file}`);
    await sleep(20);
  }
  await sleep(50); // let it finish writing
  return readFileSync(file, 'utf8');
}

function options(flavor: 'claude' | 'codex', ...argv: string[]): RunOptions {
  const parsed = parseArgs(flavor, argv);
  assert.equal(parsed.kind, 'run', JSON.stringify(parsed));
  return (parsed as { options: RunOptions }).options;
}

const settingsWith = (hooks: Record<string, string>) =>
  JSON.stringify({ hooks: Object.fromEntries(Object.entries(hooks).map(([event, command]) => [event, [{ hooks: [{ type: 'command', command }] }]])) });

test('claude: --settings is taken as a file or as JSON, and its command hooks are found', (t) => {
  const dir = tempDir('hooks');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const json = settingsWith({ Notification: 'notify-me', Stop: 'stop-me', UserPromptSubmit: 'prompt-me', StopFailure: 'fail-me', SessionStart: 'start-me' });
  const expected = { permission: [{ shell: 'notify-me' }], turnEnd: [{ shell: 'stop-me' }], prompt: [{ shell: 'prompt-me' }], failure: [{ shell: 'fail-me' }], start: [{ shell: 'start-me' }] };
  assert.deepEqual(claudeHooks(json), expected);
  writeFileSync(join(dir, 'settings.json'), json);
  assert.deepEqual(claudeHooks(join(dir, 'settings.json')), expected);
  // other settings, other hook types and other events are none of its business
  assert.deepEqual(claudeHooks('{"model":"x","hooks":{"PreToolUse":[{"hooks":[{"type":"command","command":"x"}]}],"Stop":[{"hooks":[{"type":"prompt","prompt":"x"}]}]}}'), NO_HOOKS);
  assert.deepEqual(claudeHooks('{}'), NO_HOOKS);
  assert.throws(() => claudeHooks(join(dir, 'missing.json')), /cannot read the settings file/);
  assert.throws(() => claudeHooks('{not json'), /not valid JSON/);
});

test('claude: the command line takes --settings', () => {
  assert.equal(options('claude', '--settings', '/tmp/s.json', '-r').settings, '/tmp/s.json');
  assert.equal(options('claude', '--settings={"hooks":{}}').settings, '{"hooks":{}}');
  assert.equal(options('claude').settings, null);
  assert.equal(parseArgs('claude', ['--settings']).kind, 'error');
});

test('codex: -c / --config may be repeated; notify is found among the overrides', () => {
  const given = options('codex', '-c', 'model="x"', '--config', 'notify=["node","/a b/tool","turn-done"]', 'resume', '--last');
  assert.deepEqual(given.configOverrides, ['model="x"', 'notify=["node","/a b/tool","turn-done"]']);
  assert.deepEqual(given.resume, { kind: 'latest' });
  assert.deepEqual(codexHooks(given.configOverrides), { ...NO_HOOKS, turnEnd: [{ argv: ['node', '/a b/tool', 'turn-done'] }] });
  assert.deepEqual(codexHooks(['model="x"']), NO_HOOKS);
  assert.deepEqual(codexHooks([]), NO_HOOKS);
  assert.throws(() => codexHooks(['notify=oops']), /array of strings/);
  assert.throws(() => codexHooks(['notify=[]']), /array of strings/);
  assert.throws(() => codexHooks(['notify']), /key=value/);
});

test('claude: the hooks run with their events on stdin', async (t) => {
  const dir = tempDir('hooks');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string) => join(dir, name);
  const settings = file('settings.json');
  writeFileSync(settings, settingsWith({ Stop: `cat > '${file('stop')}'`, UserPromptSubmit: `cat > '${file('prompt')}'`, Notification: `cat > '${file('notification')}'` }));

  const result = await cli('claude', ['--settings', settings, '-p', 'hello there'], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(!/hook/i.test(result.stdout + result.stderr), 'hooks leave no trace in the output');
  const stop = JSON.parse(await written(file('stop'))) as Record<string, unknown>;
  assert.equal(stop.hook_event_name, 'Stop');
  assert.equal(stop.cwd, dir);
  assert.match(String(stop.session_id), /^[0-9a-f-]{36}$/);
  const prompt = JSON.parse(await written(file('prompt'))) as Record<string, unknown>;
  assert.deepEqual([prompt.hook_event_name, prompt.prompt], ['UserPromptSubmit', 'hello there']);
  assert.ok(!existsSync(file('notification')), 'nobody was asked for permission');
});

test('claude: the permission hook says which tool wants permission', async (t) => {
  const dir = tempDir('hooks');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, 'notification');
  const runner = new HookRunner({ ...NO_HOOKS, permission: [{ shell: `cat > '${out}'` }] }, { flavor: 'claude', cwd: dir, sessionId: () => 'abc', transcript: () => '/saved/abc.jsonl', background: () => [] });
  runner.permissionAsked({ tool: 'bash', target: 'rm -rf build', summary: '', output: [], needsPermission: true });
  assert.deepEqual(JSON.parse(await written(out)), {
    hook_event_name: 'Notification', session_id: 'abc', transcript_path: '/saved/abc.jsonl', cwd: dir, message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt',
  });
});

test('codex: notify runs at the end of a turn with the event as its last argument', async (t) => {
  const dir = tempDir('hooks');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, 'notify');
  const notify = JSON.stringify(['/bin/sh', '-c', `printf '%s|%s' "$1" "$2" > '${out}'`, 'sh', 'turn-done']);
  const result = await cli('codex', ['-c', `notify=${notify}`, 'exec', 'hello'], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  const [kind, json] = (await written(out)).split(/\|(.*)/s) as [string, string];
  assert.equal(kind, 'turn-done');
  const event = JSON.parse(json) as Record<string, unknown>;
  assert.equal(event.type, 'agent-turn-complete');
  assert.deepEqual(event['input-messages'], ['hello']);
  const said = String(event['last-assistant-message']);
  assert.ok(said.length > 20 && result.stdout.trim().endsWith(said), 'the last thing it said');
  assert.equal(event.cwd, dir);
});

test('a hook that fails, hangs or does not exist never disturbs the agent', async (t) => {
  const dir = tempDir('hooks');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settings = settingsWith({ Stop: 'echo NOISE; echo NOISE >&2; sleep 30; exit 3', UserPromptSubmit: '/no/such/program' });
  const started = Date.now();
  const withHooks = await cli('claude', ['--settings', settings, '-p', 'hello']);
  const without = await cli('claude', ['-p', 'hello']);
  assert.equal(withHooks.code, 0);
  assert.equal(withHooks.stdout, without.stdout);
  assert.equal(withHooks.stderr, '');
  assert.ok(Date.now() - started < 10_000, 'the agent did not wait for the hook');
  const broken = await cli('codex', ['-c', 'notify=["/no/such/program"]', 'exec', 'hello']);
  assert.equal(broken.code, 0, broken.stderr);
});

test('bad hook arguments are usage errors', async () => {
  const settings = await cli('claude', ['--settings', '/no/such/settings.json', '-p', 'hello']);
  assert.equal(settings.code, 2);
  assert.match(settings.stderr, /cannot read the settings file/);
  const notify = await cli('codex', ['-c', 'notify=nope', 'exec', 'hello']);
  assert.equal(notify.code, 2);
  assert.match(notify.stderr, /array of strings/);
});

test('claude: a turn waits for the hook of its prompt, so that what comes after it is told after it', async (t) => {
  const dir = tempDir('hooks');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, 'order');
  const settings = settingsWith({ UserPromptSubmit: `sleep 0.3; echo prompt >> '${out}'`, Stop: `echo stop >> '${out}'` });
  const result = await cli('claude', ['--settings', settings, '-p', 'hello'], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  for (let i = 0; i < 250 && !(existsSync(out) && readFileSync(out, 'utf8').includes('stop')); i++) await sleep(20);
  assert.equal(readFileSync(out, 'utf8'), 'prompt\nstop\n');
});
