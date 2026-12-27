import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunOptions } from '../src/args.ts';
import { helpText, parseArgs } from '../src/args.ts';
import type { Flavor } from '../src/engine.ts';

function run(flavor: Flavor, ...argv: string[]): RunOptions {
  const parsed = parseArgs(flavor, argv);
  assert.equal(parsed.kind, 'run', JSON.stringify(parsed));
  return (parsed as { options: RunOptions }).options;
}

function errorOf(flavor: Flavor, ...argv: string[]): string {
  const parsed = parseArgs(flavor, argv);
  assert.equal(parsed.kind, 'error', JSON.stringify(parsed));
  return (parsed as { message: string }).message;
}

test('claude: no arguments starts a new interactive session', () => {
  assert.deepEqual(run('claude'), {
    flavor: 'claude', oneShot: false, prompt: null, resume: { kind: 'new' }, model: null, autoApprove: false, project: null,
    settings: null, configOverrides: [], addDirs: [],
  });
});

test('claude: -p and --print take the prompt', () => {
  assert.deepEqual({ ...run('claude', '-p', 'hello there') }, { ...run('claude', '--print', 'hello there') });
  const options = run('claude', '-p', 'hello there');
  assert.equal(options.oneShot, true);
  assert.equal(options.prompt, 'hello there');
});

test('claude: a bare prompt is the first prompt of an interactive session', () => {
  const options = run('claude', 'fix the bug');
  assert.equal(options.oneShot, false);
  assert.equal(options.prompt, 'fix the bug');
});

test('claude: resume flags', () => {
  assert.deepEqual(run('claude', '-c').resume, { kind: 'latest' });
  assert.deepEqual(run('claude', '--continue').resume, { kind: 'latest' });
  assert.deepEqual(run('claude', '-r').resume, { kind: 'pick' });
  assert.deepEqual(run('claude', '--resume').resume, { kind: 'pick' });
  assert.deepEqual(run('claude', '-r', 'abc-123').resume, { kind: 'id', id: 'abc-123' });
  assert.deepEqual(run('claude', '--resume=abc-123').resume, { kind: 'id', id: 'abc-123' });
  assert.deepEqual(run('claude', '-r', '--model', 'x').resume, { kind: 'pick' });
  const both = run('claude', '-p', '-r', 'abc', 'and then?');
  assert.deepEqual([both.resume, both.prompt], [{ kind: 'id', id: 'abc' }, 'and then?']);
});

test('claude: --add-dir may be repeated', () => {
  assert.deepEqual(run('claude', '--add-dir', '/a b/project', '--add-dir=/other', '-c').addDirs, ['/a b/project', '/other']);
  assert.deepEqual(run('claude', '--add-dir', '/x', 'fix it').prompt, 'fix it');
  assert.equal(parseArgs('claude', ['--add-dir']).kind, 'error');
});

test('claude: model and permission flags', () => {
  assert.equal(run('claude', '--model', 'opus').model, 'opus');
  assert.equal(run('claude', '--model=opus').model, 'opus');
  assert.equal(run('claude', '--dangerously-skip-permissions').autoApprove, true);
});

test('claude: help, version and mistakes', () => {
  assert.equal(parseArgs('claude', ['--help']).kind, 'help');
  assert.equal(parseArgs('claude', ['-h']).kind, 'help');
  assert.equal(parseArgs('claude', ['--version']).kind, 'version');
  assert.equal(parseArgs('claude', ['-v']).kind, 'version');
  assert.match(errorOf('claude', '--nope'), /unknown option '--nope'/);
  assert.match(errorOf('claude', '--model'), /needs a value/);
  assert.match(errorOf('claude', '-p', '-r'), /session id/);
});

test('codex: prompt, exec and flags', () => {
  assert.equal(run('codex').oneShot, false);
  assert.equal(run('codex', 'fix', 'it').prompt, 'fix it');
  const exec = run('codex', 'exec', 'list the files');
  assert.deepEqual([exec.oneShot, exec.prompt], [true, 'list the files']);
  assert.equal(run('codex', 'exec').prompt, null);
  assert.equal(run('codex', '-m', 'gpt-x', 'exec', 'hi').model, 'gpt-x');
  assert.equal(run('codex', '--model', 'gpt-x').model, 'gpt-x');
  assert.equal(run('codex', '--full-auto').autoApprove, true);
});

test('codex: resume', () => {
  assert.deepEqual(run('codex', 'resume').resume, { kind: 'pick' });
  assert.deepEqual(run('codex', 'resume', '--last').resume, { kind: 'latest' });
  assert.deepEqual(run('codex', 'resume', 'abc-123').resume, { kind: 'id', id: 'abc-123' });
  assert.match(errorOf('codex', '--last'), /resume/);
  assert.match(errorOf('codex', 'resume', 'a', 'b'), /at most one/);
});

test('codex: help, version and mistakes', () => {
  assert.equal(parseArgs('codex', ['--help']).kind, 'help');
  assert.equal(parseArgs('codex', ['-V']).kind, 'version');
  assert.equal(parseArgs('codex', ['--version']).kind, 'version');
  assert.match(errorOf('codex', '-p'), /unknown option/);
});

test('opencode: run, sessions and flags', () => {
  assert.equal(run('opencode').oneShot, false);
  const once = run('opencode', 'run', 'explain', 'this');
  assert.deepEqual([once.oneShot, once.prompt], [true, 'explain this']);
  assert.deepEqual(run('opencode', '-c').resume, { kind: 'latest' });
  assert.deepEqual(run('opencode', '--continue').resume, { kind: 'latest' });
  assert.deepEqual(run('opencode', '-s', 'ses_1').resume, { kind: 'id', id: 'ses_1' });
  assert.deepEqual(run('opencode', '--session', 'ses_1').resume, { kind: 'id', id: 'ses_1' });
  assert.deepEqual(run('opencode', 'run', '-c', 'more').resume, { kind: 'latest' });
  assert.equal(run('opencode', '-m', 'fake/x').model, 'fake/x');
  assert.equal(run('opencode', '--prompt', 'hello').prompt, 'hello');
  assert.equal(run('opencode', '/srv/project').project, '/srv/project');
});

test('opencode: help, version and mistakes', () => {
  assert.equal(parseArgs('opencode', ['-h']).kind, 'help');
  assert.equal(parseArgs('opencode', ['-v']).kind, 'version');
  assert.match(errorOf('opencode', '-s'), /needs a value/);
  assert.match(errorOf('opencode', 'a', 'b'), /unexpected argument/);
});

test('"--" ends the options', () => {
  assert.equal(run('claude', '-p', '--', '--not-a-flag').prompt, '--not-a-flag');
});

test('every help text documents the test hooks', () => {
  for (const flavor of ['claude', 'codex', 'opencode'] as const) {
    const help = helpText(flavor);
    assert.match(help, /Fake agent test hooks/i);
    for (const word of ['danger', 'spam', 'long', 'wide', 'unicode', 'write', 'crash', 'exit N']) assert.ok(help.includes(word), word);
  }
});
