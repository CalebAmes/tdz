// What a session looks like to a person, derived from what the server reports.
// The server knows starting / running / exited / lost, when the terminal last printed, and —
// when the agent says so itself (a hook, or a question on its screen) — that it is waiting for
// the person: Session.attention. "Needs you" and "your turn" come from that and are facts;
// "busy", "idle" and "quiet, waiting for you?" are read off the time since the last output (the
// last one is only a guess), and whether an ended one was stopped, killed or failed off its
// exit code and signal.
// Plain TypeScript with no browser or React imports, so Node can run its tests directly.
import { BUSY_WINDOW_MS, WAITING_AFTER_MS } from '../../../shared/api.ts';
import type { Session } from '../../../shared/api.ts';

export type DisplayState =
  | 'starting' // launched, nothing heard from it yet
  | 'busy' // printed something within BUSY_WINDOW_MS
  | 'idle' // quiet for a little while
  | 'needs-you' // the agent says it is asking something or wants permission (attention "needs-input")
  | 'your-turn' // the agent says it finished its turn and waits for the next prompt (attention "turn-done")
  | 'waiting' // running but quiet for more than WAITING_AFTER_MS: a guess that it may be waiting for you
  | 'detached' // its terminal was a tmux client that let go; what ran in it is still running in tmux (nothing ended)
  | 'dead' // the command ended (see `ending`)
  | 'lost'; // its host process vanished without reporting an exit

export type SessionDisplay = {
  state: DisplayState;
  /** The command is still alive (starting or running). */
  alive: boolean;
  /** How it ended; null unless the command ended (state "dead"). */
  ending: Ending | null;
  /** Milliseconds since the terminal last printed anything; null unless running. */
  quietMs: number | null;
  /** Short label for the state light, e.g. "BUSY", "NEEDS YOU 2m", "QUIET 4m", "STOPPED", "EXIT 3". */
  label: string;
  /** A few plain words where the label needs them ("hang-up", "host vanished"), or what the agent said it needs
   *  ("Claude needs your permission to use Bash"); else "". */
  detail: string;
};

/**
 * How an ended command ended, as far as exit code and signal can tell:
 *   done    — exit code 0.
 *   stopped — it was asked to stop (hang-up, Ctrl-C, terminate) and did. This is what STOP
 *             does, and what quitting an agent with Ctrl-C does: nothing went wrong.
 *   killed  — it was forced (SIGKILL), which is what "Kill now" does: abrupt, but meant.
 *   failed  — it ended by itself with an error code or another signal, or never started.
 */
export type Ending = 'done' | 'stopped' | 'killed' | 'failed';

/** A command that dies of a signal inside a shell is reported as exit code 128 + the signal's number. */
const SIGNAL_OF_EXIT_CODE: Record<number, string> = { 129: 'SIGHUP', 130: 'SIGINT', 137: 'SIGKILL', 143: 'SIGTERM' };

/** The signals that ask a command to stop, in plain words. */
const STOP_REQUESTS: Record<string, string> = { SIGHUP: 'hang-up', SIGINT: 'Ctrl-C', SIGTERM: 'terminated' };

/** The ending, its label and a word of detail for an exit code and signal as the server reports them. */
export function describeEnding(exitCode: number | null, signal: string | null): { ending: Ending; label: string; detail: string } {
  const cause = signal ?? (exitCode !== null ? (SIGNAL_OF_EXIT_CODE[exitCode] ?? null) : null);
  if (cause !== null && cause in STOP_REQUESTS) return { ending: 'stopped', label: 'STOPPED', detail: STOP_REQUESTS[cause] ?? '' };
  if (cause === 'SIGKILL') return { ending: 'killed', label: 'KILLED', detail: '' };
  if (signal) return { ending: 'failed', label: signal, detail: 'ended by a signal' };
  if (exitCode === 0) return { ending: 'done', label: 'DONE', detail: '' };
  if (exitCode === null) return { ending: 'failed', label: 'FAILED', detail: 'could not start' };
  return { ending: 'failed', label: 'EXIT ' + exitCode, detail: '' };
}

const ms = (iso: string | null): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

/** 45_000 -> "45s", 240_000 -> "4m", 7_500_000 -> "2h 05m", two days -> "2d 0h". */
export function formatQuiet(durationMs: number): string {
  const s = Math.max(0, Math.floor(durationMs / 1000));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ' + String(m % 60).padStart(2, '0') + 'm';
  return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
}

export function deriveDisplay(session: Session, now: number): SessionDisplay {
  switch (session.status) {
    case 'starting':
      return { state: 'starting', alive: true, ending: null, quietMs: null, label: 'STARTING', detail: '' };
    case 'lost':
      return { state: 'lost', alive: false, ending: null, quietMs: null, label: 'LOST', detail: 'host vanished' };
    case 'exited':
      if (isTmuxDetached(session)) {
        // Still running in tmux, and still heard (its hooks reach TDZ): what its agent says it needs
        // outranks "detached". It is not alive HERE, though — no terminal, nothing to stop.
        const said = attentionDisplay(session, now);
        if (said) return { ...said, alive: false, quietMs: null, detail: said.detail || 'detached — still running in tmux' };
        return { state: 'detached', alive: false, ending: null, quietMs: null, label: 'DETACHED', detail: detachedReason(session.lastLine) || 'still running in tmux' };
      }
      if (endedInTmuxWithoutCode(session)) return { state: 'dead', alive: false, quietMs: null, ending: 'done', label: 'DONE', detail: 'exit code not known' };
      return { state: 'dead', alive: false, quietMs: null, ...describeEnding(session.exitCode, session.signal) };
    case 'running': {
      const said = attentionDisplay(session, now);
      if (said) return said;
      // A session that has never printed is measured from its start. A browser clock that runs
      // behind the server's would give a negative time; treat that as "just now".
      const since = ms(session.lastOutputAt) ?? ms(session.createdAt) ?? now;
      const quietMs = Math.max(0, now - since);
      if (quietMs <= BUSY_WINDOW_MS) return { state: 'busy', alive: true, ending: null, quietMs, label: 'BUSY', detail: '' };
      if (quietMs <= WAITING_AFTER_MS) return { state: 'idle', alive: true, ending: null, quietMs, label: 'IDLE', detail: '' };
      // A shell sitting at its prompt is not waiting for anyone. Calling it "quiet, waiting for
      // you?" would turn every open shell amber and make that colour mean nothing.
      if (session.agent === 'shell') return { state: 'idle', alive: true, ending: null, quietMs, label: 'IDLE ' + formatQuiet(quietMs), detail: '' };
      return { state: 'waiting', alive: true, ending: null, quietMs, label: 'QUIET ' + formatQuiet(quietMs), detail: 'waiting for you?' };
    }
  }
}

/** What is shown when the agent did not say what it needs but its screen shows a question. */
const ASKING_ON_SCREEN = 'asking on its screen';

/**
 * What the agent itself says (Session.attention) wins over anything read off the clock: a session
 * that asked for permission a second ago is not "busy", and one that asked ten minutes ago is
 * not merely "quiet". The label counts how long it has been waiting once that is a minute.
 */
function attentionDisplay(session: Session, now: number): SessionDisplay | null {
  const attention = session.attention;
  if (!attention) return null;
  const waited = Math.max(0, now - (ms(attention.at) ?? now));
  const since = waited >= 60_000 ? ' ' + formatQuiet(waited) : '';
  const base = { alive: true, ending: null, quietMs: Math.max(0, now - (ms(session.lastOutputAt) ?? ms(session.createdAt) ?? now)) };
  if (attention.kind === 'needs-input') {
    return { ...base, state: 'needs-you', label: 'NEEDS YOU' + since, detail: attention.message || (attention.source === 'screen' ? ASKING_ON_SCREEN : '') };
  }
  return { ...base, state: 'your-turn', label: 'YOUR TURN' + since, detail: attention.message };
}

/**
 * The attention of a session whose agent can still speak: one that is running, and one TDZ is
 * merely detached from (it runs on in tmux, and its hooks still reach TDZ). Null for an ended
 * one, whatever it last said.
 */
export function liveAttention(session: Session): Session['attention'] {
  return session.status === 'running' || (session.tmux?.role === 'launch' && isTmuxDetached(session)) ? session.attention : null;
}

export type AttentionCounts = { needsYou: number; yourTurn: number };

/** How many sessions (running, or running on in tmux) say they need the person, and how many finished their turn. */
export function attentionCounts(sessions: readonly Session[]): AttentionCounts {
  const counts = { needsYou: 0, yourTurn: 0 };
  for (const session of sessions) {
    const kind = liveAttention(session)?.kind;
    if (kind === 'needs-input') counts.needsYou++;
    else if (kind === 'turn-done') counts.yourTurn++;
  }
  return counts;
}

/** The counts in words for a header — "2 NEED YOU" (or "1 NEEDS YOU"), "1 YOUR TURN"; null for a count of none. */
export function attentionSummary({ needsYou, yourTurn }: AttentionCounts): { needsYou: string | null; yourTurn: string | null } {
  return {
    needsYou: needsYou > 0 ? needsYou + (needsYou === 1 ? ' NEEDS YOU' : ' NEED YOU') : null,
    yourTurn: yourTurn > 0 ? yourTurn + ' YOUR TURN' : null,
  };
}

/**
 * How the server marks a session whose tmux client ended while the tmux session lives on
 * (the prefix key and d, DETACH, the session host dying): status "exited" without a code, and
 * this at the start of lastLine. The one place the app knows the wording.
 */
export const DETACHED_LINE = 'detached — still running in tmux';

/**
 * Why the server could not put a client back on the tmux session, when it said so in brackets at
 * the end of that line ("… as tdz-k3x9 (its tmux client keeps ending)"); "" otherwise.
 */
export function detachedReason(lastLine: string): string {
  return (lastLine.startsWith(DETACHED_LINE) ? /\(([^()]+)\)\s*$/.exec(lastLine)?.[1] : undefined) ?? '';
}

/**
 * The session's terminal was a tmux client that let go: TDZ's session is over (`alive` is
 * false, it takes no input), but nothing was stopped, and a restart attaches to it again.
 */
export function isTmuxDetached(session: Pick<Session, 'tmux' | 'status' | 'lastLine'>): boolean {
  return session.tmux !== null && session.status === 'exited' && session.lastLine.startsWith(DETACHED_LINE);
}

/**
 * A session TDZ started inside tmux ended, and tmux could not say how (the command's exit code
 * is recovered through a wrapper; when that fails the server reports none). It ran and it is
 * over — "done", not the "could not start" that a missing code means for other sessions.
 */
export function endedInTmuxWithoutCode(session: Pick<Session, 'tmux' | 'status' | 'exitCode' | 'signal' | 'lastLine'>): boolean {
  return session.tmux?.role === 'launch' && session.status === 'exited' && session.exitCode === null && session.signal === null && !isTmuxDetached(session);
}

/** Seconds the command has been (or was) running. */
export function runSeconds(session: Session, now: number): number {
  const start = ms(session.createdAt) ?? now;
  const end = session.status === 'running' || session.status === 'starting' ? now : (ms(session.exitedAt) ?? start);
  return Math.max(0, (end - start) / 1000);
}

const isAlive = (s: Session) => s.status === 'running' || s.status === 'starting';

/** Where a session stands in the list: the live ones, the detached ones whose agent wants something, the other ended ones. */
function rank(session: Session): number {
  if (isAlive(session)) return 0;
  return liveAttention(session) ? 1 : 2;
}

/**
 * The order of every list: the live sessions as the person put them (Session.place; a new one is
 * on top), then the ended ones, the most recently ended first. A live session keeps its place
 * whatever its agent does: agents ask and finish all the time, and rows that move for it cannot
 * be found again. That it needs the person is said on its row, in the counts and in the notices.
 */
export function sortSessions(sessions: readonly Session[]): Session[] {
  const height = (s: Session) => (isAlive(s) ? s.place : (ms(s.exitedAt) ?? ms(s.createdAt) ?? 0));
  return [...sessions].sort((a, b) => rank(a) - rank(b) || height(b) - height(a));
}

/**
 * It is over, and the lists fold it away. Not a detached one: that runs on in tmux, where its agent may
 * need the person, so it stays listed after the live ones.
 */
export const isEnded = (session: Session): boolean => !isAlive(session) && !isTmuxDetached(session);

/** The parts of a sorted list, in the order they are shown. */
export function groupSessions(sorted: readonly Session[]): { live: Session[]; detached: Session[]; ended: Session[] } {
  return { live: sorted.filter(isAlive), detached: sorted.filter((s) => !isAlive(s) && !isEnded(s)), ended: sorted.filter(isEnded) };
}

/** One the person stopped or killed did not fail. */
export const failedCount = (ended: readonly Session[]): number => ended.filter((s) => deriveDisplay(s, 0).ending === 'failed').length;

/** What zen mode's folded line says: "3 ended", or "3 ended, 1 failed". */
export function endedLine(ended: readonly Session[]): string {
  const failed = failedCount(ended);
  return ended.length + ' ended' + (failed > 0 ? ', ' + failed + ' failed' : '');
}

/** The ended sessions that are on screen: all of them, or while they are folded away only the one that is open. */
export function shownEnded(ended: Session[], open: boolean, selectedId: string | undefined): Session[] {
  return open ? ended : ended.filter((s) => s.id === selectedId);
}

/** "/home/kai/code/x" -> "~/code/x" when home is "/home/kai"; unchanged when home is unknown. */
export function displayPath(path: string, home: string | null): string {
  if (!home) return path;
  const base = home.endsWith('/') ? home.slice(0, -1) : home;
  if (path === base) return '~';
  return path.startsWith(base + '/') ? '~' + path.slice(base.length) : path;
}
