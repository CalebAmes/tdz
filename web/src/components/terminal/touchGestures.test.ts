// The long press against the gestures it must not get in the way of. The terminal and the page are stand-ins; the clock is the test's.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Terminal } from '@xterm/xterm';
import { enableTouchGestures } from './touchGestures.ts';

type Point = [x: number, y: number];

function setUp() {
  mock.timers.enable({ apis: ['setTimeout'] });
  const frames: ((now: number) => void)[] = [];
  Object.assign(globalThis, { window: globalThis, requestAnimationFrame: (fn: (now: number) => void) => frames.push(fn), cancelAnimationFrame: () => (frames.length = 0) });
  const surface = new EventTarget();
  const seen: string[] = [];
  let now = 0;
  const term = {
    rows: 40,
    modes: { mouseTrackingMode: 'none' },
    buffer: { active: { type: 'normal' } },
    element: { querySelector: () => ({ clientHeight: 400, style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }) }) },
    scrollLines: () => seen.push('scroll'),
  };
  const gestures = enableTouchGestures(term as unknown as Terminal, surface as HTMLElement, {
    sendInput: () => seen.push('input'),
    onPinch: () => seen.push('pinch'),
    onHold: (x, y) => seen.push('hold ' + x + ',' + y),
  });
  const finger = (type: string, ...points: Point[]) => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperties(event, { touches: { value: points.map(([clientX, clientY]) => ({ clientX, clientY })) }, timeStamp: { value: now } });
    surface.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return {
    seen,
    down: (...points: Point[]) => finger('touchstart', ...points),
    move: (...points: Point[]) => finger('touchmove', ...points),
    up: (...left: Point[]) => finger('touchend', ...left),
    wait(ms: number) {
      now += ms;
      mock.timers.tick(ms);
    },
    dispose() {
      gestures.dispose();
      mock.timers.reset();
    },
  };
}

function gesture(name: string, run: (g: ReturnType<typeof setUp>) => void) {
  test(name, () => {
    const g = setUp();
    try {
      run(g);
    } finally {
      g.dispose();
    }
  });
}

gesture('a finger held still is a long press, once, and nothing more comes of that touch', (g) => {
  g.down([50, 100]);
  g.move([52, 103]);
  g.wait(600);
  assert.deepEqual(g.seen, ['hold 50,100']);
  g.move([52, 300]);
  g.wait(1000);
  assert.equal(g.up(), true, 'no click follows');
  assert.deepEqual(g.seen, ['hold 50,100']);
});

gesture('a tap is not one, and is left to the browser', (g) => {
  g.down([50, 100]);
  g.wait(100);
  assert.equal(g.up(), false);
  g.wait(1000);
  assert.deepEqual(g.seen, []);
});

gesture('a finger that moves is not one, up, down or sideways, however long it then rests', (g) => {
  g.down([50, 100]);
  g.move([50, 130]);
  g.wait(1000);
  g.up();
  assert.deepEqual([...new Set(g.seen)], ['scroll']);
  g.seen.length = 0;
  g.wait(1000);
  g.down([50, 100]);
  g.up();
  g.down([50, 100]);
  g.move([64, 100]);
  g.wait(1000);
  g.up();
  assert.deepEqual(g.seen, []);
});

gesture('a second finger makes it a pinch', (g) => {
  g.down([50, 100]);
  g.wait(300);
  g.down([50, 100], [150, 100]);
  g.wait(1000);
  g.move([0, 100], [200, 100]);
  g.up([0, 100]);
  g.up();
  assert.deepEqual(g.seen, ['pinch']);
});

gesture('a finger that stops a glide is not one; the next is', (g) => {
  g.down([50, 100]);
  g.wait(10);
  g.move([50, 160]);
  g.up();
  g.seen.length = 0;
  g.down([50, 100]);
  g.wait(1000);
  g.up();
  assert.deepEqual(g.seen, []);
  g.down([50, 100]);
  g.wait(1000);
  assert.deepEqual(g.seen, ['hold 50,100']);
});
