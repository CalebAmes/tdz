import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Decision, Step, ToolCall, TurnView } from '../src/engine.ts';
import { createPace, Interrupted, NOTES_FILE, parseSpeed, planTurn, runTurn, SimulatedCrash, SPAM_LINES } from '../src/engine.ts';
import { createRng } from '../src/ipsum.ts';
import type { Block } from '../src/render.ts';
import { blocksToMarkdown } from '../src/render.ts';

const plan = (prompt: string, askPermission = true, seed = 'plan') => planTurn(prompt, createRng(seed), { askPermission });
const kinds = (steps: Step[]) => steps.map((step) => step.kind);
const permissionCalls = (steps: Step[]) => steps.filter((step) => step.kind === 'tool' && step.call.needsPermission);

/** A view that only writes down what it is asked to show. */
class Recorder implements TurnView {
  readonly log: string[] = [];
  private readonly decision: Decision;

  constructor(decision: Decision = 'yes') {
    this.decision = decision;
  }

  async thinking(): Promise<void> {
    this.log.push('think');
  }

  async text(blocks: Block[]): Promise<void> {
    this.log.push('text:' + blocksToMarkdown(blocks));
  }

  async tool(call: ToolCall): Promise<void> {
    this.log.push('tool:' + call.tool);
  }

  async askPermission(): Promise<Decision> {
    this.log.push('ask');
    return this.decision;
  }

  bulk(lines: string[]): void {
    this.log.push('bulk:' + lines.length);
  }

  interrupted(): void {
    this.log.push('interrupted');
  }

  finished(): void {
    this.log.push('finished');
  }
}

function play(prompt: string, view: TurnView, options: { cwd?: string; signal?: AbortSignal; askPermission?: boolean } = {}) {
  const rng = createRng('play');
  return runTurn(planTurn(prompt, rng, { askPermission: options.askPermission ?? true }), view, {
    pace: createPace(0),
    signal: options.signal ?? new AbortController().signal,
    prompt,
    cwd: options.cwd ?? tmpdir(),
    rng,
  });
}

test('a plan starts with thinking and ends with text', () => {
  const steps = plan('hello');
  assert.equal(steps[0]?.kind, 'think');
  assert.equal(steps[steps.length - 1]?.kind, 'text');
});

test('the same seed and prompt give the same plan', () => {
  assert.deepEqual(plan('hello there'), plan('hello there'));
});

test('"danger" always plans a permission question, unless nobody can be asked', () => {
  for (const seed of ['a', 'b', 'c', 'd', 'e']) {
    assert.equal(permissionCalls(plan('this is danger', true, seed)).length, 1, seed);
    assert.equal(permissionCalls(plan('this is danger', false, seed)).length, 0, seed);
  }
  assert.equal(permissionCalls(plan('DANGER!')).length, 1);
});

test('permission is asked for about one plain prompt in three', () => {
  const rng = createRng('ratio');
  let asked = 0;
  for (let i = 0; i < 300; i++) asked += permissionCalls(planTurn('hello', rng, { askPermission: true })).length;
  assert.ok(asked > 60 && asked < 140, String(asked));
});

test('hook words are whole words', () => {
  assert.ok(!kinds(plan('a dangerous crashing spammer')).some((kind) => kind === 'crash' || kind === 'spam'));
});

test('"crash", "spam" and "exit N" plan their steps', () => {
  assert.deepEqual(kinds(plan('please crash')), ['think', 'crash']);
  assert.deepEqual(plan('spam me').find((step) => step.kind === 'spam'), { kind: 'spam', lines: SPAM_LINES });
  assert.deepEqual(plan('then exit 7').at(-1), { kind: 'exit', code: 7 });
});

test('"long" plans about a minute of words', () => {
  const words = plan('a long one').reduce((sum, step) => sum + (step.kind === 'text' ? blocksToMarkdown(step.blocks).split(/\s+/).length : 0), 0);
  assert.ok(words >= 2000, String(words));
});

test('running a plan shows it, and reports what to keep', async () => {
  const view = new Recorder();
  const result = await play('hello', view, { askPermission: false });
  assert.equal(view.log[0], 'think');
  assert.equal(view.log.at(-1), 'finished');
  assert.equal(result.outcome, 'done');
  assert.equal(result.exitCode, null);
  assert.ok(result.shown.length > 0 && result.shown.every((step) => step.kind === 'text' || step.kind === 'tool'));
  assert.ok(result.usage.outputTokens > 0);
});

test('answering no stops the turn with an acknowledgement', async () => {
  const view = new Recorder('no');
  const result = await play('danger', view);
  assert.equal(result.outcome, 'denied');
  const asked = view.log.indexOf('ask');
  assert.match(view.log[asked + 1] ?? '', /^text:Understood/);
  assert.equal(view.log[asked + 2], 'finished');
});

test('answering yes runs the tool; "always" is reported', async () => {
  const yes = new Recorder('yes');
  assert.equal((await play('danger', yes)).always, false);
  assert.match(yes.log[yes.log.indexOf('ask') + 1] ?? '', /^tool:/);
  assert.equal((await play('danger', new Recorder('always'))).always, true);
});

test('"exit N" reports the exit code after answering', async () => {
  const result = await play('exit 42', new Recorder(), { askPermission: false });
  assert.equal(result.exitCode, 42);
});

test('"crash" rejects with the simulated crash', async () => {
  await assert.rejects(play('crash', new Recorder()), SimulatedCrash);
});

test('"spam" prints all its lines', async () => {
  const view = new Recorder();
  await play('spam', view, { askPermission: false });
  const lines = view.log.filter((entry) => entry.startsWith('bulk:')).reduce((sum, entry) => sum + Number(entry.slice(5)), 0);
  assert.equal(lines, SPAM_LINES);
});

test('"write" appends to the notes file in the working directory, and nowhere else', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'fake-agent-write-'));
  await play('write', new Recorder(), { cwd, askPermission: false });
  const first = readFileSync(join(cwd, NOTES_FILE), 'utf8');
  assert.match(first, /^# Fake agent notes\n\n## \d{4}-/);
  await play('write', new Recorder(), { cwd, askPermission: false });
  const second = readFileSync(join(cwd, NOTES_FILE), 'utf8');
  assert.ok(second.startsWith(first) && second.length > first.length);
  assert.equal(second.match(/^# /gm)?.length, 1);
});

test('an aborted turn ends as interrupted', async () => {
  const abort = new AbortController();
  const view = new Recorder();
  view.thinking = async () => {
    abort.abort();
    await createPace(0).sleep(10, abort.signal);
  };
  const result = await play('hello', view, { signal: abort.signal });
  assert.equal(result.outcome, 'interrupted');
  assert.deepEqual(view.log, ['interrupted', 'finished']);
});

test('pace: speed scales the waiting, zero removes it, abort interrupts it', async () => {
  let started = Date.now();
  await createPace(0).sleep(5000);
  assert.ok(Date.now() - started < 500);
  started = Date.now();
  await createPace(10).sleep(400);
  const took = Date.now() - started;
  assert.ok(took >= 30 && took < 300, String(took));
  const abort = new AbortController();
  const sleeping = createPace(1).sleep(5000, abort.signal);
  abort.abort();
  await assert.rejects(sleeping, Interrupted);
});

test('FAKE_AGENT_SPEED values', () => {
  assert.equal(parseSpeed(undefined), 1);
  assert.equal(parseSpeed('instant'), 0);
  assert.equal(parseSpeed('0'), 0);
  assert.equal(parseSpeed('2.5'), 2.5);
  assert.equal(parseSpeed('fast'), null);
  assert.equal(parseSpeed('-1'), null);
});
