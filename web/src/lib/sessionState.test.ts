import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUSY_WINDOW_MS, WAITING_AFTER_MS } from '../../../shared/api.ts';
import type { Session } from '../../../shared/api.ts';
import { DETACHED_LINE, detachedReason, endedInTmuxWithoutCode, isTmuxDetached, attentionCounts, attentionSummary, deriveDisplay, describeEnding, displayPath, endedLine, formatQuiet, groupSessions, isEnded, liveAttention, runSeconds, shownEnded, sortSessions } from './sessionState.ts';

const NOW = Date.parse('2026-11-29T12:00:00.000Z');
const ago = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const inTmux = { name: 'tdz-abc', role: 'launch' as const };
const detachedLine = DETACHED_LINE + ' as tdz-abc';

function session(over: Partial<Session> = {}): Session {
  return {
    id: 's1',
    name: 'claude · neon-market',
    named: false,
    title: null,
    folder: null,
    agent: 'claude',
    command: 'claude',
    profileId: 'claude',
    cwd: '/home/kai/code/neon-market',
    status: 'running',
    exitCode: null,
    signal: null,
    createdAt: ago(10 * 60_000),
    exitedAt: null,
    place: Date.parse(over.createdAt ?? ago(10 * 60_000)), // as nobody has moved any: the last started is on top
    lastOutputAt: ago(1000),
    lastLine: '',
    cols: 80,
    rows: 24,
    viewers: 0,
    fake: true,
    agentPath: null,
    agentName: null,
    attention: null,
    git: null,
    project: null,
    tmux: null,
    account: null,
    signIn: false,
    clock: null,
    switching: null,
    moved: null,
    atLimit: { autoSwitch: null, autoContinue: null },
    ...over,
  };
}

test('running and printing right now is busy', () => {
  const d = deriveDisplay(session({ lastOutputAt: ago(500) }), NOW);
  assert.equal(d.state, 'busy');
  assert.equal(d.alive, true);
  assert.equal(d.label, 'BUSY');
});

test('the busy window and the waiting threshold are inclusive on the calm side', () => {
  assert.equal(deriveDisplay(session({ lastOutputAt: ago(BUSY_WINDOW_MS) }), NOW).state, 'busy');
  assert.equal(deriveDisplay(session({ lastOutputAt: ago(BUSY_WINDOW_MS + 1) }), NOW).state, 'idle');
  assert.equal(deriveDisplay(session({ lastOutputAt: ago(WAITING_AFTER_MS) }), NOW).state, 'idle');
  assert.equal(deriveDisplay(session({ lastOutputAt: ago(WAITING_AFTER_MS + 1) }), NOW).state, 'waiting');
});

test('waiting shows how long it has been quiet, and keeps counting', () => {
  const s = session({ lastOutputAt: ago(4 * 60_000 + 20_000) });
  assert.equal(deriveDisplay(s, NOW).label, 'QUIET 4m');
  assert.equal(deriveDisplay(s, NOW + 60_000).label, 'QUIET 5m');
  assert.equal(deriveDisplay(s, NOW).quietMs, 4 * 60_000 + 20_000);
});

const asks = (msAgo: number, message = '', source: 'hook' | 'screen' = 'hook') => ({ kind: 'needs-input' as const, source, at: ago(msAgo), message });
const turnDone = (msAgo: number) => ({ kind: 'turn-done' as const, source: 'hook' as const, at: ago(msAgo), message: '' });

test('what the agent says wins over the clock: it needs you, with its own words', () => {
  // printing a second ago would be "busy"; it asked, so it needs you
  const d = deriveDisplay(session({ lastOutputAt: ago(500), attention: asks(2000, 'Claude needs your permission to use Bash') }), NOW);
  assert.deepEqual([d.state, d.alive, d.label, d.detail], ['needs-you', true, 'NEEDS YOU', 'Claude needs your permission to use Bash']);
  // and ten minutes of silence after asking is not merely "quiet"
  const long = deriveDisplay(session({ lastOutputAt: ago(10 * 60_000), attention: asks(10 * 60_000) }), NOW);
  assert.deepEqual([long.state, long.label, long.detail], ['needs-you', 'NEEDS YOU 10m', '']);
});

test('a question read off the screen says where the knowledge comes from when there are no words', () => {
  assert.equal(deriveDisplay(session({ attention: asks(1000, '', 'screen') }), NOW).detail, 'asking on its screen');
  assert.equal(deriveDisplay(session({ attention: asks(1000, 'hello', 'screen') }), NOW).detail, 'hello');
});

test('a finished turn is your turn, and counts how long it has been yours', () => {
  const d = deriveDisplay(session({ attention: turnDone(30_000) }), NOW);
  assert.deepEqual([d.state, d.label, d.detail], ['your-turn', 'YOUR TURN', '']);
  assert.equal(deriveDisplay(session({ attention: turnDone(3 * 60_000) }), NOW).label, 'YOUR TURN 3m');
  // a shell can say it too (tdz-signal by hand)
  assert.equal(deriveDisplay(session({ agent: 'shell', attention: turnDone(1000) }), NOW).state, 'your-turn');
});

test('an ended session needs nobody, whatever it last said', () => {
  const ended = session({ status: 'exited', exitCode: 0, exitedAt: ago(1000), attention: asks(5000, 'too late') });
  assert.equal(deriveDisplay(ended, NOW).state, 'dead');
  assert.equal(liveAttention(ended), null);
  assert.equal(deriveDisplay(session({ status: 'starting', attention: asks(100) }), NOW).state, 'starting');
});

test('attentionCounts counts running sessions only; the summary names what there is', () => {
  const list = [
    session({ id: 'a', attention: asks(1000) }),
    session({ id: 'b', attention: asks(2000) }),
    session({ id: 'c', attention: turnDone(1000) }),
    session({ id: 'd' }),
    session({ id: 'e', status: 'exited', exitCode: 0, attention: asks(1000) }),
  ];
  assert.deepEqual(attentionCounts(list), { needsYou: 2, yourTurn: 1 });
  assert.deepEqual(attentionSummary({ needsYou: 2, yourTurn: 1 }), { needsYou: '2 NEED YOU', yourTurn: '1 YOUR TURN' });
  assert.deepEqual(attentionSummary({ needsYou: 1, yourTurn: 0 }), { needsYou: '1 NEEDS YOU', yourTurn: null });
  assert.deepEqual(attentionSummary({ needsYou: 0, yourTurn: 0 }), { needsYou: null, yourTurn: null });
});

test('a running session that never printed is measured from its start', () => {
  assert.equal(deriveDisplay(session({ lastOutputAt: null, createdAt: ago(1000) }), NOW).state, 'busy');
  assert.equal(deriveDisplay(session({ lastOutputAt: null, createdAt: ago(5 * 60_000) }), NOW).label, 'QUIET 5m');
});

test('a browser clock behind the server does not produce negative quiet times', () => {
  const d = deriveDisplay(session({ lastOutputAt: ago(-30_000) }), NOW);
  assert.equal(d.quietMs, 0);
  assert.equal(d.state, 'busy');
});

test('starting and lost', () => {
  const starting = deriveDisplay(session({ status: 'starting', lastOutputAt: null }), NOW);
  assert.deepEqual([starting.state, starting.alive, starting.label], ['starting', true, 'STARTING']);
  const lost = deriveDisplay(session({ status: 'lost' }), NOW);
  assert.deepEqual([lost.state, lost.alive, lost.ending, lost.detail], ['lost', false, null, 'host vanished']);
});

test('a shell at its prompt stays idle however long it is quiet', () => {
  const shell = deriveDisplay(session({ agent: 'shell', lastOutputAt: ago(12 * 60_000) }), NOW);
  assert.deepEqual([shell.state, shell.label, shell.detail], ['idle', 'IDLE 12m', '']);
  assert.equal(deriveDisplay(session({ agent: 'shell', lastOutputAt: ago(WAITING_AFTER_MS) }), NOW).label, 'IDLE');
  assert.equal(deriveDisplay(session({ agent: 'shell', lastOutputAt: ago(500) }), NOW).state, 'busy');
  // any other kind, a custom command included, may well be waiting for an answer
  assert.equal(deriveDisplay(session({ agent: 'custom', lastOutputAt: ago(12 * 60_000) }), NOW).state, 'waiting');
});

test('exit code 0 is done; an error code is a failure', () => {
  const done = deriveDisplay(session({ status: 'exited', exitCode: 0, exitedAt: ago(1000) }), NOW);
  assert.deepEqual([done.state, done.alive, done.ending, done.label], ['dead', false, 'done', 'DONE']);

  const odd = deriveDisplay(session({ status: 'exited', exitCode: 7 }), NOW);
  assert.deepEqual([odd.ending, odd.label, odd.detail], ['failed', 'EXIT 7', '']);

  const neverStarted = deriveDisplay(session({ status: 'exited', exitCode: null, signal: null }), NOW);
  assert.deepEqual([neverStarted.ending, neverStarted.label, neverStarted.detail], ['failed', 'FAILED', 'could not start']);
});

test('a session that was asked to stop is stopped, not failed', () => {
  // STOP hangs up; depending on the command the server sees the signal or the shell's 128 + n
  assert.deepEqual(describeEnding(null, 'SIGHUP'), { ending: 'stopped', label: 'STOPPED', detail: 'hang-up' });
  assert.deepEqual(describeEnding(129, null), { ending: 'stopped', label: 'STOPPED', detail: 'hang-up' });
  assert.deepEqual(describeEnding(null, 'SIGTERM'), { ending: 'stopped', label: 'STOPPED', detail: 'terminated' });
  assert.deepEqual(describeEnding(143, null), { ending: 'stopped', label: 'STOPPED', detail: 'terminated' });
  assert.deepEqual(describeEnding(null, 'SIGINT'), { ending: 'stopped', label: 'STOPPED', detail: 'Ctrl-C' });
  assert.deepEqual(describeEnding(130, null), { ending: 'stopped', label: 'STOPPED', detail: 'Ctrl-C' });
  assert.equal(deriveDisplay(session({ status: 'exited', exitCode: null, signal: 'SIGHUP' }), NOW).ending, 'stopped');
});

test('a forced kill is its own ending; any other signal is a failure', () => {
  assert.deepEqual(describeEnding(null, 'SIGKILL'), { ending: 'killed', label: 'KILLED', detail: '' });
  assert.deepEqual(describeEnding(137, null), { ending: 'killed', label: 'KILLED', detail: '' });
  assert.deepEqual(describeEnding(null, 'SIGSEGV'), { ending: 'failed', label: 'SIGSEGV', detail: 'ended by a signal' });
  assert.deepEqual(describeEnding(139, null), { ending: 'failed', label: 'EXIT 139', detail: '' });
});

test('formatQuiet', () => {
  assert.equal(formatQuiet(0), '0s');
  assert.equal(formatQuiet(59_999), '59s');
  assert.equal(formatQuiet(60_000), '1m');
  assert.equal(formatQuiet(59 * 60_000 + 59_000), '59m');
  assert.equal(formatQuiet(2 * 3600_000 + 5 * 60_000), '2h 05m');
  assert.equal(formatQuiet(49 * 3600_000), '2d 1h');
  assert.equal(formatQuiet(-5), '0s');
});

test('runSeconds counts to now while alive and to the exit afterwards', () => {
  assert.equal(runSeconds(session({ createdAt: ago(90_000) }), NOW), 90);
  assert.equal(runSeconds(session({ status: 'exited', createdAt: ago(90_000), exitedAt: ago(30_000) }), NOW), 60);
  assert.equal(runSeconds(session({ status: 'lost', createdAt: ago(90_000), exitedAt: null }), NOW), 0);
});

test('sortSessions puts live sessions first, then the most recently ended', () => {
  const list = [
    session({ id: 'old-dead', status: 'exited', exitCode: 0, createdAt: ago(9000), exitedAt: ago(8000) }),
    session({ id: 'old-live', createdAt: ago(7000) }),
    session({ id: 'new-dead', status: 'exited', exitCode: 1, createdAt: ago(9500), exitedAt: ago(100) }),
    session({ id: 'new-live', status: 'starting', createdAt: ago(50) }),
    session({ id: 'lost', status: 'lost', createdAt: ago(20_000), exitedAt: null }),
  ];
  assert.deepEqual(
    sortSessions(list).map((s) => s.id),
    ['new-live', 'old-live', 'new-dead', 'old-dead', 'lost'],
  );
  assert.equal(list[0]?.id, 'old-dead', 'the input is not reordered');
});

test('sortSessions leaves a live session in its place when it asks something or finishes its turn', () => {
  const list = [
    session({ id: 'busy-new', createdAt: ago(100) }),
    session({ id: 'turn', createdAt: ago(9000), attention: turnDone(500) }),
    session({ id: 'asks-late', createdAt: ago(8000), attention: asks(1000) }),
    session({ id: 'dead', status: 'exited', exitCode: 1, createdAt: ago(9500), exitedAt: ago(50), attention: asks(60) }),
    session({ id: 'asks-first', createdAt: ago(20_000), attention: asks(7000) }),
    session({ id: 'busy-old', createdAt: ago(5000) }),
  ];
  assert.deepEqual(
    sortSessions(list).map((s) => s.id),
    ['busy-new', 'busy-old', 'asks-late', 'turn', 'asks-first', 'dead'],
  );
});

test('sortSessions keeps the live sessions as the person put them; the ended ones go by when they ended', () => {
  const list = [
    session({ id: 'new', createdAt: ago(100), place: 1 }),
    session({ id: 'ended-first', status: 'exited', exitCode: 0, createdAt: ago(200), exitedAt: ago(90), place: 5 }),
    session({ id: 'old', createdAt: ago(9000), place: 3 }),
    session({ id: 'ended-last', status: 'exited', exitCode: 0, createdAt: ago(9500), exitedAt: ago(50), place: 2 }),
    session({ id: 'middle', createdAt: ago(5000), place: 4 }),
  ];
  assert.deepEqual(
    sortSessions(list).map((s) => s.id),
    ['middle', 'old', 'new', 'ended-last', 'ended-first'],
  );
});

test('groupSessions parts the live, the detached and the ended ones, each in the order of the list', () => {
  const list = [
    session({ id: 'live' }),
    session({ id: 'starting', status: 'starting' }),
    session({ id: 'detached', status: 'exited', tmux: inTmux, lastLine: detachedLine }),
    session({ id: 'done', status: 'exited', exitCode: 0 }),
    session({ id: 'lost', status: 'lost' }),
    session({ id: 'over-in-tmux', status: 'exited', exitCode: 0, tmux: inTmux }),
  ];
  const { live, detached, ended } = groupSessions(list);
  assert.deepEqual([live, detached, ended].map((g) => g.map((s) => s.id)), [['live', 'starting'], ['detached'], ['done', 'lost', 'over-in-tmux']]);
  assert.deepEqual(list.filter(isEnded), ended);
});

test('endedLine counts the ended ones and says how many of them failed', () => {
  const ended = (over: Partial<Session>) => session({ status: 'exited', ...over });
  const calm = [ended({ exitCode: 0 }), ended({ signal: 'SIGHUP' }), ended({ exitCode: 130 }), ended({ signal: 'SIGKILL' }), session({ status: 'lost' })];
  assert.equal(endedLine(calm.slice(0, 1)), '1 ended');
  assert.equal(endedLine(calm), '5 ended', 'stopped, killed and lost are not failed');
  assert.equal(endedLine([...calm.slice(0, 2), ended({ exitCode: 3 })]), '3 ended, 1 failed');
  assert.equal(endedLine([ended({ exitCode: 1 }), ended({ signal: 'SIGSEGV' })]), '2 ended, 2 failed');
});

test('shownEnded: folded away, only the session that is open keeps its row', () => {
  const ended = ['a', 'b', 'c'].map((id) => session({ id, status: 'exited', exitCode: 0 }));
  const ids = (open: boolean, selected?: string) => shownEnded(ended, open, selected).map((s) => s.id);
  assert.deepEqual(ids(true, 'b'), ['a', 'b', 'c']);
  assert.deepEqual(ids(false, 'b'), ['b']);
  assert.deepEqual(ids(false, 'a-live-one'), []);
  assert.deepEqual(ids(false), []);
});

test('displayPath shows the home folder as ~', () => {
  assert.equal(displayPath('/home/kai/code/x', '/home/kai'), '~/code/x');
  assert.equal(displayPath('/home/kai', '/home/kai'), '~');
  assert.equal(displayPath('/home/kai', '/home/kai/'), '~');
  assert.equal(displayPath('/home/kairo/x', '/home/kai'), '/home/kairo/x');
  assert.equal(displayPath('/srv/x', '/home/kai'), '/srv/x');
  assert.equal(displayPath('/srv/x', null), '/srv/x');
});

// ---- tmux: a client that let go ----
test('detached: a tmux client that ended while its tmux session lives on', () => {
  assert.equal(isTmuxDetached({ tmux: inTmux, status: 'exited', lastLine: detachedLine }), true);
  assert.equal(isTmuxDetached({ tmux: { name: 'work', role: 'attach' }, status: 'exited', lastLine: detachedLine }), true);
  assert.equal(isTmuxDetached({ tmux: inTmux, status: 'running', lastLine: detachedLine }), false);
  assert.equal(isTmuxDetached({ tmux: inTmux, status: 'exited', lastLine: '[exited]' }), false);
  assert.equal(isTmuxDetached({ tmux: inTmux, status: 'lost', lastLine: detachedLine }), false);
  // an ordinary session that happened to print the words is not a tmux client
  assert.equal(isTmuxDetached({ tmux: null, status: 'exited', lastLine: detachedLine }), false);
});

test('a detached session is neither failed nor done: it says where the work still runs', () => {
  // the server reports no exit code for it, which would otherwise read "FAILED · could not start"
  const d = deriveDisplay(session({ status: 'exited', exitCode: null, signal: null, exitedAt: ago(5000), tmux: inTmux, lastLine: detachedLine }), NOW);
  assert.equal(d.state, 'detached');
  assert.equal(d.label, 'DETACHED');
  assert.equal(d.detail, 'still running in tmux');
  assert.equal(d.ending, null);
  // TDZ's own session is over: no input, no STOP — the card offers RE-ATTACH
  assert.equal(d.alive, false);
});

test('a detached session still has its voice: what its agent says it needs outranks "detached", is counted like that of a running one, and it leads the ended ones', () => {
  const base = { status: 'exited' as const, exitCode: null, signal: null, exitedAt: ago(5000), tmux: inTmux, lastLine: detachedLine + ' (its tmux client keeps ending)' };
  const needs = deriveDisplay(session({ ...base, attention: asks(3 * 60_000, 'Claude needs your permission to use Bash') }), NOW);
  assert.deepEqual([needs.state, needs.label, needs.detail, needs.alive, needs.quietMs], ['needs-you', 'NEEDS YOU 3m', 'Claude needs your permission to use Bash', false, null]);
  const turn = deriveDisplay(session({ ...base, attention: turnDone(1000) }), NOW);
  assert.deepEqual([turn.state, turn.label, turn.detail, turn.alive], ['your-turn', 'YOUR TURN', 'detached — still running in tmux', false], 'not alive HERE: no terminal, nothing to stop');
  assert.equal(liveAttention(session({ ...base, attention: asks(1000) }))?.kind, 'needs-input');
  // a window onto somebody's tmux session that let go leaves the list; should one linger, it says nothing
  assert.equal(liveAttention(session({ ...base, tmux: { name: 'work', role: 'attach' }, attention: asks(1000) })), null);

  const list = [
    session({ id: 'run', createdAt: ago(1000) }),
    session({ id: 'detached-asks', ...base, attention: asks(9000) }),
    session({ id: 'detached-quiet', ...base }),
    session({ id: 'run-turn', attention: turnDone(500) }),
  ];
  assert.deepEqual(attentionCounts(list), { needsYou: 1, yourTurn: 1 });
  assert.deepEqual(sortSessions(list).map((s) => s.id), ['run', 'run-turn', 'detached-asks', 'detached-quiet']);
});

test('a tmux session that really ended is told like any other ending', () => {
  const gone = deriveDisplay(session({ status: 'exited', exitCode: 0, exitedAt: ago(5000), tmux: inTmux, lastLine: '[exited]' }), NOW);
  assert.equal(gone.state, 'dead');
  assert.equal(gone.label, 'DONE');
  const failed = deriveDisplay(session({ status: 'exited', exitCode: 3, exitedAt: ago(5000), tmux: inTmux, lastLine: 'boom' }), NOW);
  assert.equal(failed.label, 'EXIT 3');
});

test('a session started in tmux that ended without a recoverable exit code is done, not failed', () => {
  const ended = session({ status: 'exited', exitCode: null, signal: null, exitedAt: ago(5000), tmux: inTmux, lastLine: '[exited]' });
  assert.equal(endedInTmuxWithoutCode(ended), true);
  const d = deriveDisplay(ended, NOW);
  assert.equal(d.state, 'dead');
  assert.equal(d.ending, 'done');
  assert.equal(d.label, 'DONE');
  assert.equal(d.detail, 'exit code not known');
  // the same facts without tmux mean the command never started
  assert.equal(deriveDisplay(session({ status: 'exited', exitCode: null, signal: null, exitedAt: ago(5000) }), NOW).label, 'FAILED');
  // a window onto someone else's tmux session reports its client's own code; none is a failure to start
  assert.equal(endedInTmuxWithoutCode({ ...ended, tmux: { name: 'work', role: 'attach' } }), false);
  // detached is its own state, and a code or a signal is told as usual
  assert.equal(endedInTmuxWithoutCode({ ...ended, lastLine: detachedLine }), false);
  assert.equal(endedInTmuxWithoutCode({ ...ended, exitCode: 7 }), false);
  assert.equal(endedInTmuxWithoutCode({ ...ended, signal: 'SIGHUP' }), false);
});

test('a detached session says why no client could be put back on it, when the server said', () => {
  assert.equal(detachedReason(detachedLine), '');
  assert.equal(detachedReason(detachedLine + ' (its tmux client keeps ending)'), 'its tmux client keeps ending');
  assert.equal(detachedReason(detachedLine + ' (could not confirm that it stopped: tmux did not answer)'), 'could not confirm that it stopped: tmux did not answer');
  // brackets on some other line mean nothing
  assert.equal(detachedReason('done (3 files)'), '');
  const d = deriveDisplay(session({ status: 'exited', exitCode: null, exitedAt: ago(5000), tmux: inTmux, lastLine: detachedLine + ' (its tmux client keeps ending)' }), NOW);
  assert.equal(d.state, 'detached');
  assert.equal(d.detail, 'its tmux client keeps ending');
});
