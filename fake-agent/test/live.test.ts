import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FrameWriter, LiveRegion } from '../src/live.ts';
import type { LiveFrame } from '../src/live.ts';

function fakeScreen(): { cols: number; rows: number; writes: string[]; write(text: string): void } {
  const writes: string[] = [];
  return { cols: 40, rows: 10, writes, write: (text) => writes.push(text) };
}

const dialog: LiveFrame = { lines: ['Do you want to proceed?', '> 1. Yes', '  2. No'], cursor: null };

test('the live region is silent when asked to draw what is already on screen', () => {
  const screen = fakeScreen();
  const live = new LiveRegion(screen);
  live.render(dialog);
  assert.equal(screen.writes.length, 1);
  // A spinner timer that keeps asking while the program waits at a dialog.
  for (let i = 0; i < 50; i++) live.render({ lines: [...dialog.lines], cursor: null });
  assert.equal(screen.writes.length, 1);
});

test('the live region writes again when a line, the cursor or the screen changes', () => {
  const screen = fakeScreen();
  const live = new LiveRegion(screen);
  live.render(dialog);
  live.render({ lines: ['Do you want to proceed?', '  1. Yes', '> 2. No'], cursor: null });
  assert.equal(screen.writes.length, 2);
  live.render({ lines: ['input'], cursor: { row: 0, col: 2 } });
  live.render({ lines: ['input'], cursor: { row: 0, col: 3 } });
  assert.equal(screen.writes.length, 4);
  // Printing above the live lines always writes, and leaves them drawn.
  live.print(['a finished line'], { lines: ['input'], cursor: { row: 0, col: 3 } });
  live.render({ lines: ['input'], cursor: { row: 0, col: 3 } });
  assert.equal(screen.writes.length, 5);
  // After the screen was cleared or resized the same frame has to be drawn once more.
  live.forget();
  live.render({ lines: ['input'], cursor: { row: 0, col: 3 } });
  assert.equal(screen.writes.length, 6);
});

test('the full-screen writer skips identical screens until told the terminal changed', () => {
  const screen = fakeScreen();
  const frames = new FrameWriter(screen);
  frames.write('screen one');
  frames.write('screen one');
  frames.write('screen two');
  frames.write('screen two');
  assert.deepEqual(screen.writes, ['screen one', 'screen two']);
  frames.forget();
  frames.write('screen two');
  assert.equal(screen.writes.length, 3);
});
