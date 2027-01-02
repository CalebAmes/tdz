import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Attention, Session } from '../../../shared/api.ts';
import { noticeFor } from '../../../shared/notices.ts';
import { DETACHED_LINE } from './sessionState.ts';
import { inAppPath, notifyState, rewordedEvents, signalEvents, signalLine, titleWithCount, unannounced, wanted } from './notify.ts';

function session(over: Partial<Session> = {}): Session {
  return {
    id: 's1',
    name: 'migrate-db',
    named: false,
    title: null,
    folder: null,
    agent: 'claude',
    command: 'claude',
    profileId: 'claude',
    cwd: '/home/kai/srv/ramen-api',
    status: 'running',
    exitCode: null,
    signal: null,
    createdAt: '2026-11-29T11:50:00.000Z',
    exitedAt: null,
    place: 1,
    lastOutputAt: '2026-11-29T11:59:59.000Z',
    lastLine: '',
    cols: 80,
    rows: 24,
    viewers: 0,
    fake: true,
    agentPath: null,
    agentName: null,
    attention: null,
    git: null,
    tmux: null,
    project: null,
    account: null,
    signIn: false,
    clock: null,
    switching: null,
    moved: null,
    atLimit: { autoSwitch: null, autoContinue: null },
    ...over,
  };
}
const asks = (at: string, message = 'Claude needs your permission to use Bash'): Attention => ({ kind: 'needs-input', source: 'hook', at, message });
const turnDone = (at: string): Attention => ({ kind: 'turn-done', source: 'hook', at, message: '' });
const T1 = '2026-11-29T12:00:00.000Z';
const T2 = '2026-11-29T12:00:30.000Z';

test('a session that starts to need the person is one event, with its words', () => {
  const asking = session({ attention: asks(T1) });
  assert.deepEqual(signalEvents([session()], [asking]), [{ kind: 'needs-input', session: asking }]);
});

test('the same pending question is not announced again, whatever else changes', () => {
  const before = [session({ attention: asks(T1) })];
  assert.deepEqual(signalEvents(before, [session({ attention: asks(T1), lastLine: 'Do you want to proceed?', viewers: 1 })]), []);
  // the words may be filled in later (the screen saw it first, then the hook said why): still the same question
  assert.deepEqual(signalEvents([session({ attention: asks(T1, '') })], [session({ attention: asks(T1) })]), []);
});

test('words that arrive for a standing question are a rewording, not a new event', () => {
  const seen = session({ attention: asks(T1, '') });
  const explained = session({ attention: asks(T1) });
  assert.deepEqual(rewordedEvents([seen], [explained]), [{ kind: 'needs-input', session: explained }]);
  assert.deepEqual(rewordedEvents([explained], [explained]), []);
  // a new question (another moment) is news, not a rewording; so is a first one
  assert.deepEqual(rewordedEvents([seen], [session({ attention: asks(T2) })]), []);
  assert.deepEqual(rewordedEvents([session()], [explained]), []);
});

test('a question answered and asked again is announced again', () => {
  // even when the clearing in between was never seen (both changes arrived in one push of the list)
  assert.equal(signalEvents([session({ attention: asks(T1) })], [session({ attention: asks(T2) })]).length, 1);
  assert.equal(signalEvents([session({ attention: asks(T1) })], [session()]).length, 0, 'answering it is no event');
});

test('the same attention is announced once, even when it left the list for a moment', () => {
  const announced = new Map<string, string>();
  const asking = session({ attention: asks(T1) });
  // it asks; an arrow key makes the server drop the attention; it returns, begun at the same moment
  assert.equal(unannounced(signalEvents([session()], [asking]), announced).length, 1);
  assert.deepEqual(signalEvents([asking], [session()]), []);
  const back = signalEvents([session()], [asking]);
  assert.equal(back.length, 1, 'the lists alone cannot tell');
  assert.deepEqual(unannounced(back, announced), [], 'the memory can');
  // a really new question (another moment) is said; so is the turn that ends after it
  assert.equal(unannounced(signalEvents([session()], [session({ attention: asks(T2) })]), announced).length, 1);
  assert.equal(unannounced(signalEvents([asking], [session({ attention: turnDone(T2) })]), announced).length, 1);
  // each session has its own memory
  assert.equal(unannounced(signalEvents([session({ id: 'other' })], [session({ id: 'other', attention: asks(T1) })]), announced).length, 1);
});

test('a tmux client that lets go is not an ending', () => {
  const attached = session({ tmux: { name: 'work', role: 'attach' } });
  const detached = session({ tmux: { name: 'work', role: 'attach' }, status: 'exited', exitCode: 0, lastLine: DETACHED_LINE + ' as work' });
  assert.deepEqual(signalEvents([attached], [detached]), []);
  // the tmux session itself ending is one
  assert.equal(signalEvents([attached], [session({ tmux: { name: 'work', role: 'attach' }, status: 'exited', exitCode: 0, lastLine: '[exited]' })]).length, 1);
});

test('a session TDZ is only detached from is still heard — and its end, when it comes, is news', () => {
  const inTmux = { name: 'tdz-abc', role: 'launch' as const };
  const running = session({ tmux: inTmux });
  const detached = session({ tmux: inTmux, status: 'exited', exitCode: null, lastLine: DETACHED_LINE + ' as tdz-abc (its tmux client keeps ending)' });
  assert.deepEqual(signalEvents([running], [detached]), [], 'detaching is not an event');
  // what its agent says while detached
  assert.deepEqual(signalEvents([detached], [{ ...detached, attention: asks(T1) }]).map((e) => e.kind), ['needs-input']);
  assert.deepEqual(signalEvents([{ ...detached, attention: asks(T1) }], [{ ...detached, attention: turnDone(T2) }]).map((e) => e.kind), ['turn-done']);
  // a turn that was done before it was detached is not said again
  assert.deepEqual(signalEvents([{ ...running, attention: turnDone(T1) }], [{ ...detached, attention: turnDone(T1) }]), []);
  // the server finds its tmux session gone: it has ended
  const gone = { ...detached, lastLine: 'its tmux session is gone — it ended while TDZ was not attached to it' };
  assert.deepEqual(signalEvents([detached], [gone]).map((e) => e.kind), ['exited']);
  assert.deepEqual(signalEvents([gone], [gone]), []);
  // attached again: nothing to say
  assert.deepEqual(signalEvents([detached], [running]), []);
});

test('needing input after a finished turn, and the other way round, are events of their own', () => {
  assert.deepEqual(
    signalEvents([session({ attention: asks(T1) })], [session({ attention: turnDone(T2) })]).map((e) => e.kind),
    ['turn-done'],
  );
  assert.deepEqual(
    signalEvents([session({ attention: turnDone(T1) })], [session({ attention: asks(T2) })]).map((e) => e.kind),
    ['needs-input'],
  );
});

test('a live session that ends is an event that says how; one that was already over is not', () => {
  const ended = (over: Partial<Session>) => signalEvents([session()], [session({ status: 'exited', ...over })]).map(signalLine);
  assert.deepEqual(ended({ exitCode: 0 }), ['migrate-db ended — Finished.']);
  assert.deepEqual(ended({ exitCode: 3 }), ['migrate-db ended — Failed — EXIT 3']);
  assert.deepEqual(ended({ signal: 'SIGHUP' }), ['migrate-db ended — Stopped.']);
  assert.deepEqual(ended({ status: 'lost' }), ['migrate-db ended — Lost — its host vanished.']);
  assert.deepEqual(signalEvents([session({ status: 'exited', exitCode: 0 })], [session({ status: 'exited', exitCode: 0 })]), []);
  // it ended with a question still on record: the ending is the news
  assert.deepEqual(
    signalEvents([session({ attention: asks(T1) })], [session({ status: 'exited', exitCode: 1, attention: asks(T1) })]).map((e) => e.kind),
    ['exited'],
  );
});

test('a session seen for the first time can need the person but cannot have just ended', () => {
  assert.deepEqual(
    signalEvents([], [session({ attention: asks(T1) })]).map((e) => e.kind),
    ['needs-input'],
  );
  assert.deepEqual(signalEvents([], [session({ status: 'exited', exitCode: 1 })]), []);
  assert.deepEqual(signalEvents([session()], []), [], 'a deleted session says nothing');
});

test('several sessions in one change each get their event', () => {
  const events = signalEvents([session({ id: 'a' }), session({ id: 'b' }), session({ id: 'c' })], [session({ id: 'a', attention: asks(T1) }), session({ id: 'b', status: 'exited', exitCode: 0 }), session({ id: 'c' })]);
  assert.deepEqual(
    events.map((e) => e.session.id + ':' + e.kind),
    ['a:needs-input', 'b:exited'],
  );
});

test('Settings.notify chooses the kinds', () => {
  const notify = { needsInput: true, turnDone: false, exited: true };
  assert.deepEqual([wanted('needs-input', notify), wanted('turn-done', notify), wanted('exited', notify)], [true, false, true]);
});

test('the line of a toast: the headline, and the words when there are any', () => {
  const asking = session({ attention: asks(T1) });
  assert.equal(signalLine({ kind: 'needs-input', session: asking }), 'migrate-db needs you — Claude needs your permission to use Bash');
  // no words from the agent: the headline says it all
  assert.equal(signalLine({ kind: 'needs-input', session: session({ attention: asks(T1, '') }) }), 'migrate-db needs you');
  assert.equal(signalLine({ kind: 'turn-done', session: session({ attention: turnDone(T1) }) }), 'migrate-db — your turn');
});

test('an address from outside is followed only when it stays inside the app', () => {
  const origin = 'https://tdz.example';
  assert.equal(inAppPath('/sessions/abc', origin), '/sessions/abc');
  assert.equal(inAppPath('/agents/view?path=%2Fhome%2Fkai%2Fagents#mcp', origin), '/agents/view?path=%2Fhome%2Fkai%2Fagents#mcp');
  assert.equal(inAppPath('https://tdz.example/system', origin), '/system', 'our own origin written out is still ours');
  // every one of these starts with a slash, or looks harmless, and names another site or no page at all
  for (const address of ['//evil.example/x', '/\\evil.example/x', '/\t/evil.example/x', '\\\\evil.example', 'https://evil.example/sessions/abc', 'http://tdz.example/system', 'javascript:alert(1)', 'data:text/html,x']) {
    assert.equal(inAppPath(address, origin), null, JSON.stringify(address));
  }
  for (const notText of [undefined, null, 42, { url: '/' }]) assert.equal(inAppPath(notText, origin), null);
});

test('the tab title carries the count only while somebody needs the person', () => {
  assert.equal(titleWithCount('TDZ // Sessions', 2), '(2) TDZ // Sessions');
  assert.equal(titleWithCount('TDZ — Temporal Dead Zone', 0), 'TDZ — Temporal Dead Zone');
});

test('notifyState says why a browser cannot notify', () => {
  const desktop = { hasNotification: true, secure: true, android: false };
  assert.equal(notifyState({ ...desktop, permission: 'default' }), 'ask');
  assert.equal(notifyState({ ...desktop, permission: 'granted' }), 'granted');
  assert.equal(notifyState({ ...desktop, permission: 'denied' }), 'blocked');
  assert.equal(notifyState({ ...desktop, hasNotification: false, permission: null }), 'unsupported');
  // plain http: the reason is the address, whatever the browser pretends to offer
  assert.equal(notifyState({ ...desktop, secure: false, permission: 'default' }), 'insecure');
  assert.equal(notifyState({ ...desktop, hasNotification: false, secure: false, permission: null }), 'insecure');
  // Android: the page cannot show one even when allowed; push can
  assert.equal(notifyState({ ...desktop, android: true, permission: 'granted' }), 'push-only');
});

test('a session called by its title says in the words which agent it is, and where; a typed name stands alone', () => {
  const titled = session({ name: 'claude · app 2', title: 'Fix the login' });
  assert.equal(signalLine({ kind: 'needs-input', session: { ...titled, attention: asks(T1) } }), 'Fix the login needs you — claude · app 2: Claude needs your permission to use Bash');
  assert.equal(signalLine({ kind: 'turn-done', session: { ...titled, attention: turnDone(T1) } }), 'Fix the login — your turn — claude · app 2');
  assert.deepEqual(noticeFor({ ...titled, status: 'exited', exitCode: 0 }, 'exited'), { title: 'Fix the login ended', body: 'claude · app 2: Finished.', tag: 'tdz-s1', url: '/sessions/s1' });
  assert.equal(signalLine({ kind: 'turn-done', session: { ...titled, name: 'mine', named: true, attention: turnDone(T1) } }), 'mine — your turn');
});
