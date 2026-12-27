import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frameAt, nextChange, stepAt } from './spriteFrames.ts';

test('a loop starts on its first frame and comes round again', () => {
  const t = { frames: 4, fps: 4, loop: true, from: stepAt(10_100, 4) }; // started at 10.1 s: step 40
  assert.equal(frameAt(10_100, t), 0);
  assert.equal(frameAt(10_249, t), 0);
  assert.equal(frameAt(10_250, t), 1); // the next grid line, not 250 ms after the start
  assert.equal(frameAt(10_999, t), 3);
  assert.equal(frameAt(11_000, t), 0);
});

test('two animations of one speed change frame at the same instants', () => {
  const a = { frames: 6, fps: 5, loop: true, from: stepAt(1_030, 5) };
  const b = { frames: 6, fps: 5, loop: true, from: stepAt(1_170, 5) };
  assert.equal(nextChange(1_180, a), 1_200);
  assert.equal(nextChange(1_180, b), 1_200);
});

test('an arrival plays once and stays on its last frame', () => {
  const t = { frames: 6, fps: 8, loop: false, from: stepAt(0, 8) };
  assert.equal(frameAt(0, t), 0);
  assert.equal(frameAt(500, t), 4);
  assert.equal(frameAt(625, t), 5);
  assert.equal(frameAt(60_000, t), 5);
  assert.equal(nextChange(500, t), 625);
  assert.equal(nextChange(625, t), null);
});

test('a delayed animation waits on its first frame', () => {
  const t = { frames: 6, fps: 8, loop: false, from: stepAt(1_000, 8) }; // to start at 1 s
  assert.equal(frameAt(200, t), 0);
  assert.equal(nextChange(200, t), 1_125);
  assert.equal(frameAt(1_130, t), 1);
});
