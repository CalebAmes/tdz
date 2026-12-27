import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BIN, cli, tempDir } from './helpers.ts';

/** The one-shot command line of each flavour for a prompt. */
const ONE_SHOT: Record<string, (prompt: string) => string[]> = {
  claude: (prompt) => ['-p', prompt],
  codex: (prompt) => ['exec', prompt],
  opencode: (prompt) => ['run', prompt],
};

for (const [flavor, args] of Object.entries(ONE_SHOT)) {
  test(`${flavor}: one-shot prints a plain answer and exits 0`, async () => {
    const result = await cli(flavor, args('hello'));
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /[A-Z][a-z].+\./);
    assert.ok(!result.stdout.includes('\x1b'), 'no escape sequences on plain output');
  });

  test(`${flavor}: the same seed gives the same answer`, async () => {
    const [a, b] = await Promise.all([cli(flavor, args('hello')), cli(flavor, args('hello'))]);
    assert.equal(a.stdout, b.stdout);
    const other = await cli(flavor, args('hello'), { env: { FAKE_AGENT_SEED: 'something else' } });
    assert.notEqual(a.stdout, other.stdout);
  });

  test(`${flavor}: "exit 7" exits with code 7 after answering`, async () => {
    const result = await cli(flavor, args('please exit 7'));
    assert.equal(result.code, 7);
    assert.match(result.stdout, /Exiting with code 7/);
  });

  test(`${flavor}: "crash" prints an error and exits with code 1`, async () => {
    const result = await cli(flavor, args('now crash'));
    assert.equal(result.code, 1);
    assert.match(result.stderr, /simulated crash/);
  });

  test(`${flavor}: the prompt is read from stdin when none is given`, async () => {
    const [piped, asArgument] = await Promise.all([cli(flavor, [], { stdin: 'exit 3\n' }), cli(flavor, args('exit 3'))]);
    assert.equal(piped.code, 3);
    assert.equal(piped.stdout, asArgument.stdout);
  });

  test(`${flavor}: no prompt at all is a usage error`, async () => {
    const result = await cli(flavor, []);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /no prompt/);
  });

  test(`${flavor}: "spam" prints 2000 numbered lines`, async () => {
    const result = await cli(flavor, args('spam'));
    assert.equal(result.code, 0);
    assert.equal(result.stdout.split('\n').filter((line) => /^\[\d{4}\] /.test(line)).length, 2000);
  });

  test(`${flavor}: never asks for permission without a terminal`, async () => {
    const result = await cli(flavor, args('danger'));
    assert.equal(result.code, 0);
    assert.ok(!/proceed|Permission|Would you like/.test(result.stdout + result.stderr));
  });

  test(`${flavor}: "write" appends to the notes file in the working directory`, async () => {
    const cwd = tempDir('cwd');
    await cli(flavor, args('write it down'), { cwd });
    await cli(flavor, args('write it down'), { cwd });
    assert.deepEqual(readdirSync(cwd), ['fake-agent-notes.md']);
    assert.equal(readFileSync(join(cwd, 'fake-agent-notes.md'), 'utf8').match(/^## /gm)?.length, 2);
  });

  test(`${flavor}: --version, --help and unknown options`, async () => {
    const version = await cli(flavor, ['--version']);
    assert.equal(version.code, 0);
    assert.match(version.stdout, /\d+\.\d+\.\d+/);
    const help = await cli(flavor, ['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /Usage: /);
    assert.match(help.stdout, /test hooks/);
    const unknown = await cli(flavor, ['--no-such-option']);
    assert.equal(unknown.code, 2);
    assert.match(unknown.stderr, /unknown option/);
  });
}

test('codex exec keeps stdout for the answer and reports progress on stderr', async () => {
  const result = await cli('codex', ['exec', 'hello']);
  assert.match(result.stderr, /OpenAI Codex \(fake\)/);
  assert.match(result.stderr, /session id: [0-9a-f-]{36}/);
  assert.match(result.stderr, /tokens used/);
  assert.ok(!result.stdout.includes('Codex'));
});

test('fake-agent --flavor X is the same as the X command', async () => {
  const [direct, viaLauncher] = await Promise.all([cli('claude', ['-p', 'hello']), cli('fake-agent', ['--flavor', 'claude', '-p', 'hello'])]);
  assert.equal(viaLauncher.stdout, direct.stdout);
  assert.equal((await cli('fake-agent', ['--flavor=opencode', '--version'])).code, 0);
});

test('fake-agent without a valid flavour is a usage error', async () => {
  assert.equal((await cli('fake-agent', [])).code, 2);
  assert.equal((await cli('fake-agent', ['--flavor', 'gemini'])).code, 2);
  assert.equal((await cli('fake-agent', ['--help'])).code, 0);
});

test('the launchers work through a symlink and from another directory', async () => {
  const dir = tempDir('link');
  symlinkSync(join(BIN, 'claude'), join(dir, 'my-claude'));
  const result = await cli(join(dir, 'my-claude'), ['--version'], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Claude Code/);
});

test('a bad FAKE_AGENT_SPEED is a usage error', async () => {
  const result = await cli('claude', ['-p', 'hello'], { env: { FAKE_AGENT_SPEED: 'warp' } });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /FAKE_AGENT_SPEED/);
});

test('one-shot runs write nothing into the working directory', async () => {
  const cwd = tempDir('cwd');
  await cli('claude', ['-p', 'hello danger spam'], { cwd });
  assert.ok(!existsSync(join(cwd, 'fake-agent-notes.md')));
  assert.deepEqual(readdirSync(cwd), []);
});
