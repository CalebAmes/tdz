import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShelf } from './keptTerminals.ts';

/** Stand-ins that note what is done to them. */
function setUp(max = 2) {
  const log: string[] = [];
  const over = new Map<string, () => void>();
  const make = (name: string, keepable = true) => ({
    hide(onOver: () => void) {
      log.push('hide ' + name);
      over.set(name, onOver);
      return keepable;
    },
    dispose: () => void log.push('dispose ' + name),
  });
  const shelf = createShelf<ReturnType<typeof make>>(() => max);
  return { shelf, make, log, over };
}

test('the terminals used last are kept, the one that left first is disposed', () => {
  const { shelf, make, log } = setUp();
  const [a, b, c] = [make('a'), make('b'), make('c')];
  shelf.put('a', a);
  shelf.put('b', b);
  assert.equal(shelf.take('a'), a); // used again: now b has been away the longest
  shelf.put('a', a);
  shelf.put('c', c);
  assert.deepEqual(log, ['hide a', 'hide b', 'hide a', 'hide c', 'dispose b']);
  assert.equal(shelf.take('b'), undefined);
  assert.equal(shelf.peek('a'), a);
  assert.equal(shelf.take('c'), c);
  assert.equal(shelf.take('c'), undefined, 'handed out once');
});

test('one that cannot be kept, or whose session ends in the background, is disposed', () => {
  const { shelf, make, log, over } = setUp();
  shelf.put('a', make('a', false));
  assert.equal(shelf.peek('a'), undefined);
  shelf.put('b', make('b'));
  over.get('b')?.();
  assert.equal(shelf.peek('b'), undefined);
  assert.deepEqual(log, ['hide a', 'dispose a', 'hide b', 'dispose b']);
});

test('a session has one terminal in the background', () => {
  const { shelf, make, log } = setUp();
  const second = make('second');
  shelf.put('a', make('first'));
  shelf.put('a', second);
  assert.equal(shelf.peek('a'), second);
  assert.deepEqual(log, ['hide first', 'dispose first', 'hide second']);
});
