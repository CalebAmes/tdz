import assert from 'node:assert/strict';
import { test } from 'node:test';
import { terminalTitle } from '../src/title.ts';

test('each flavour titles its terminal in its own way', () => {
  const cwd = '/home/kai/code/neon-market';
  const topic = 'Fix the login form\nand the tests, then look at the price rounding';
  assert.deepEqual([0, 1, 2, null].map((frame) => terminalTitle('claude', { topic: 'Fix it', cwd, frame })), ['⠂ Fix it', '⠐ Fix it', '⠂ Fix it', '✳ Fix it']);
  assert.equal(terminalTitle('claude', { topic: null, cwd, frame: null }), '✳ Claude Code');
  assert.equal(terminalTitle('claude', { topic, cwd, frame: null }), '✳ Fix the login form and the tests, the…');
  assert.deepEqual([terminalTitle('codex', { topic, cwd, frame: 0 }), terminalTitle('codex', { topic, cwd, frame: null })], ['⠋ neon-market', 'neon-market']);
  assert.deepEqual([terminalTitle('opencode', { topic: 'Fix it', cwd, frame: null }), terminalTitle('opencode', { topic: null, cwd, frame: null })], ['OC | Fix it', 'OpenCode']);
});
