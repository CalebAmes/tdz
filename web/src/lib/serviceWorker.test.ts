// The service worker itself (public/sw.js), run in a sandbox with a stand-in for `self`: what it
// shows for a push, and where a tap may lead. It is plain JavaScript outside the bundle, so this
// is the only place its logic is exercised without a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { THEMES, iconFolder } from '../../../shared/themes.ts';

const ORIGIN = 'https://tdz.example';
const source = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');

type Shown = { title: string; options: { body: string; tag: string; icon: string; badge: string; data: { url: string } } };
type Win = { focused: boolean; posted: unknown[]; postMessage(message: unknown): void; focus(): Promise<void> };

function worker(windows: Win[] = []) {
  const handlers = new Map<string, (event: never) => void>();
  const shown: Shown[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: (event: never) => void) => handlers.set(type, handler),
    skipWaiting: () => undefined,
    registration: { showNotification: async (title: string, options: Shown['options']) => void shown.push({ title, options }) },
    clients: { claim: async () => undefined, matchAll: async () => windows, openWindow: async (url: string) => void opened.push(url) },
  };
  runInNewContext(source, { self, URL });
  const dispatch = async (type: string, event: object) => {
    let done: Promise<unknown> = Promise.resolve();
    handlers.get(type)?.({ ...event, waitUntil: (work: Promise<unknown>) => (done = work) } as never);
    await done;
  };
  return {
    shown,
    opened,
    push: (payload: unknown) => dispatch('push', { data: { json: () => (typeof payload === 'string' ? JSON.parse(payload) : payload), text: () => String(payload) } }),
    tap: (url: unknown) => dispatch('notificationclick', { notification: { close: () => undefined, data: { url } } }),
  };
}
const win = (focused = false): Win => ({ focused, posted: [], postMessage(message) { this.posted.push(message); }, focus: async () => undefined });

test('a push shows the notice the server sent', async () => {
  const sw = worker();
  await sw.push({ title: 'migrate-db needs you', body: 'Claude needs your permission to use Bash', tag: 'tdz-abc', url: '/sessions/abc', sessionId: 'abc' });
  assert.equal(sw.shown.length, 1);
  assert.deepEqual([sw.shown[0]?.title, sw.shown[0]?.options.body, sw.shown[0]?.options.tag, sw.shown[0]?.options.data.url], ['migrate-db needs you', 'Claude needs your permission to use Bash', 'tdz-abc', '/sessions/abc']);
});

test('its icons are those of the theme the server names, and only ever its own', async () => {
  const sw = worker();
  const own = THEMES.map(({ id }) => iconFolder(id));
  const others = [undefined, 'https://else.where/', '/icons/../api/', '/icons//x/'];
  for (const sent of [...own, ...others]) await sw.push({ title: 'x', body: '', tag: 'x', url: '/', icons: sent });
  const folders = [...own, ...others.map(() => '/icons/')];
  assert.deepEqual(sw.shown.map((s) => s.options.icon), folders.map((folder) => folder + 'icon-192.png'));
  assert.deepEqual(sw.shown.map((s) => s.options.badge), folders.map((folder) => folder + 'badge-96.png'));
});

test('a push is never silent: what cannot be read is shown as text', async () => {
  const sw = worker();
  await sw.push('not json at all');
  await sw.push({ nothing: 'useful' });
  assert.deepEqual(
    sw.shown.map((s) => [s.title, s.options.body, s.options.data.url]),
    [
      ['TDZ', 'not json at all', '/'],
      ['TDZ', '', '/'],
    ],
  );
});

test('a notification only ever leads into the app', async () => {
  const sw = worker();
  // each of these would leave the origin if handed to openWindow as it is
  for (const url of ['https://evil.example/x', '//evil.example/x', '/\\evil.example/x', '/\t/evil.example/x', 'javascript:alert(1)', 'data:text/html,hi', 42, null]) {
    await sw.push({ title: 't', body: 'b', tag: 'g', url });
  }
  assert.deepEqual([...new Set(sw.shown.map((s) => s.options.data.url))], ['/']);
  // and what stays inside is kept whole, as a path
  await sw.push({ title: 't', body: 'b', tag: 'g', url: ORIGIN + '/sessions/a%20b?x=1#top' });
  assert.equal(sw.shown.at(-1)?.options.data.url, '/sessions/a%20b?x=1#top');
});

test('a tap asks the open window to go there, the one in front first; with none it opens one', async () => {
  const [back, front] = [win(), win(true)];
  const sw = worker([back, front]);
  await sw.tap('/sessions/abc');
  // (compared as text: the message was made inside the sandbox, by its own Object)
  assert.equal(JSON.stringify(front.posted), JSON.stringify([{ t: 'tdz-open', url: '/sessions/abc' }]));
  assert.deepEqual(back.posted, []);
  assert.deepEqual(sw.opened, []);

  const alone = worker([]);
  await alone.tap('/sessions/abc');
  assert.deepEqual(alone.opened, ['/sessions/abc']);
});

test('a tap on a notification whose address was tampered with stays in the app', async () => {
  const sw = worker([]);
  await sw.tap('/\\evil.example/x');
  await sw.tap(undefined);
  assert.deepEqual(sw.opened, ['/', '/']);
});
