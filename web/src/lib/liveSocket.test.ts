// Resting (a terminal in the background): a lost connection is made again only on wake(). The page and its sockets are stand-ins; the clock is the test's.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { openLiveSocket } from './liveSocket.ts';

function setUp() {
  mock.timers.enable({ apis: ['setTimeout'] });
  const sockets: FakeSocket[] = [];
  class FakeSocket extends EventTarget {
    static OPEN = 1;
    readyState = 0;
    constructor() {
      super();
      sockets.push(this);
    }
    open() {
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
  }
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const window = Object.assign(new EventTarget(), { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
  Object.assign(globalThis, { WebSocket: FakeSocket, document: page, window, location: { protocol: 'http:', host: 'tdz.test' } });
  const seen: string[] = [];
  const socket = openLiveSocket({ path: '/ws/x', onStatus: (status) => seen.push(status), onMessage: () => {} });
  return { socket, sockets, seen, window };
}

test('resting with a connection: it stays, and once lost it is made again on waking only', () => {
  const { socket, sockets, seen, window } = setUp();
  sockets[0]?.open();
  socket.rest(true);
  assert.equal(sockets[0]?.readyState, 1);
  assert.equal(socket.wake(), true);
  socket.rest(true);
  sockets[0]?.close();
  mock.timers.tick(60_000);
  window.dispatchEvent(new Event('online'));
  socket.reconnect();
  assert.equal(sockets.length, 1);
  assert.equal(seen.at(-1), 'retrying');
  assert.equal(socket.wake(), false);
  assert.equal(sockets.length, 2);
  sockets[1]?.close(); // awake again: it goes on trying
  mock.timers.tick(60_000);
  assert.equal(sockets.length, 3);
  socket.close();
  mock.timers.reset();
});

test('resting without a connection worth keeping: the attempt under way is dropped', () => {
  const { socket, sockets } = setUp();
  socket.rest(false);
  assert.equal(sockets[0]?.readyState, 3);
  mock.timers.tick(60_000);
  assert.equal(sockets.length, 1);
  assert.equal(socket.wake(), false);
  assert.equal(sockets.length, 2);
  socket.close();
  mock.timers.reset();
});
