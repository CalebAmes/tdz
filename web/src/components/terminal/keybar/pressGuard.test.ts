import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ECHO_MS, clickFires, createPressGuard } from './pressGuard.ts';

/** What the browser sends after a touch that ended at `at`: mousedown, mouseup, click on `target`, a few milliseconds later. */
function echoOf(guard: ReturnType<typeof createPressGuard<string>>, at: number, target: string) {
  return [1, 2, 3].map((ms) => guard.judge(at + ms, (key) => key === target));
}
const plain = (detail: number) => ({ onClickOnly: false, detail });
const onClick = (detail: number) => ({ onClickOnly: true, detail });

test('a tap on a key: the click that follows is its own echo — the key does not fire twice', () => {
  const guard = createPressGuard<string>();
  guard.began();
  guard.released('scroll', 1000);
  assert.deepEqual(echoOf(guard, 1000, 'scroll'), ['own', 'own', 'own']);
  // Chromium marks that click like one from a keyboard (detail 0); it is still the echo
  assert.equal(clickFires('own', plain(0)), false);
  assert.equal(clickFires('own', plain(1)), false);
});

test('the key slid away under the finger: the click lands on ANOTHER key, and that key does nothing', () => {
  const guard = createPressGuard<string>();
  guard.began();
  guard.released('scroll', 1000); // "scroll" fired on release; the tray grew; "+ win" is under the finger now
  assert.deepEqual(echoOf(guard, 1000, '+ win'), ['stray', 'stray', 'stray']);
  for (const detail of [0, 1]) {
    assert.equal(clickFires('stray', plain(detail)), false, 'a key that fires on release');
    assert.equal(clickFires('stray', onClick(detail)), false, 'a key that fires on its click');
  }
  // also late, as on a slow phone — and also when it lands on nothing of ours (the terminal)
  assert.equal(guard.judge(1000 + ECHO_MS, (key) => key === 'win ›'), 'stray');
  assert.equal(guard.judge(1400, () => false), 'stray');
});

test('a new press ends the echo of the one before: two quick taps on two keys are two presses', () => {
  const guard = createPressGuard<string>();
  guard.began();
  guard.released('up', 1000);
  guard.began(); // the finger is down again, 120 ms later, on another key
  assert.equal(guard.judge(1125, (key) => key === 'down'), 'none');
  guard.released('down', 1200);
  assert.deepEqual(echoOf(guard, 1200, 'down'), ['own', 'own', 'own']);
  assert.deepEqual(echoOf(guard, 1200, 'up'), ['stray', 'stray', 'stray']);
});

test('after a while a click is no echo: a keyboard or a screen reader activates a key with it', () => {
  const guard = createPressGuard<string>();
  assert.equal(guard.judge(5, () => true), 'none', 'no press yet');
  guard.released('esc', 1000);
  assert.equal(guard.judge(1000 + ECHO_MS + 1, (key) => key === 'enter'), 'none');
  assert.equal(guard.judge(1001, (key) => key === 'enter'), 'none', 'and the press is forgotten');
  assert.equal(clickFires('none', plain(0)), true, 'no pointer behind it: a keyboard');
  assert.equal(clickFires('none', plain(1)), false, 'a mouse click: the key fired when the button came up');
});

test('a key that acts inside the click (it focuses the terminal, which raises the keyboard only there)', () => {
  // tapped: nothing on release, then its own click
  assert.equal(clickFires('own', onClick(0)), true);
  assert.equal(clickFires('own', onClick(1)), true);
  // clicked with a mouse long after, or from a keyboard
  assert.equal(clickFires('none', onClick(1)), true);
  assert.equal(clickFires('none', onClick(0)), true);
});
