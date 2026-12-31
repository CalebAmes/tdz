// tmux as the app shows it: the list of tmux sessions on the machine, and what a TDZ session
// that is a tmux client is called. Plain TypeScript (no browser or React imports); tmux.test.ts.
// (Whether such a session is "detached" is a matter of its state: isTmuxDetached in sessionState.ts.)
import type { Session, TmuxSession, TmuxStatus } from '../../../shared/api.ts';
import { sessionByline, sessionName } from '../../../shared/session-name.ts';
import type { NamedSession } from '../../../shared/session-name.ts';
import { displayPath, formatQuiet, isTmuxDetached } from './sessionState.ts';

/** STOP on this session only detaches: it is a window onto a tmux session that was there before. */
export const stopOnlyDetaches = (session: Pick<Session, 'tmux'>) => session.tmux?.role === 'attach';

/** What to type in any terminal on the machine to reach a tmux session; the name is quoted when a shell would read it as more than one word. */
export function tmuxAttachCommand(name: string): string {
  return 'tmux attach -t ' + (/^[\w@%+=:,./-]+$/.test(name) ? name : "'" + name.replaceAll("'", "'\\''") + "'");
}

export type TmuxRow = {
  session: TmuxSession;
  /** What the row is called: tmux's name for it or, where it stands for a TDZ session that has a better one, that session's. */
  name: string;
  /** What goes small with that: the made-up name of a session called by its title, and tmux's name when `name` is another; "" for neither. */
  byline: string;
  /** "3 windows", "1 window" */
  windows: string;
  /** "2 clients", "1 client", or "" when nobody is attached */
  clients: string;
  /** The active pane's folder, with the home folder as "~". */
  where: string;
  /** The active pane's program, "top"; "" when tmux did not say. */
  command: string;
  /** "active", or "quiet 4m" once nothing has happened in it for a minute. */
  activity: string;
  /**
   * The TDZ session this tmux session already belongs to, to open instead of attaching again: the
   * one attached to it right now, or — for a tdz-… session — the TDZ session it IS, also in a
   * moment when its client is gone. Null: nothing of TDZ's is on it, the main button attaches.
   */
  opens: string | null;
  /**
   * That TDZ session is only detached from it right now (it has no terminal on it, see
   * isTmuxDetached): the main button attaches again — which brings the same session back —
   * instead of opening a page with nothing live on it.
   */
  detached: boolean;
};

export type TmuxView = {
  /** The sessions to list: the person's own, and TDZ's that no session in TDZ's list stands for any more. */
  rows: TmuxRow[];
  /** TDZ's own tmux sessions that are on screen already as TDZ sessions: listed only on request. */
  mirrored: TmuxRow[];
};

const count = (n: number, one: string) => n + ' ' + one + (n === 1 ? '' : 's');

/** Under this, a tmux session counts as active: tmux's clock ticks in whole seconds and status lines repaint. */
const ACTIVE_MS = 60_000;

/** What this needs to know of TDZ's own sessions (status and last line: to tell a detached one). */
type Known = Pick<Session, 'id' | 'tmux'> & Partial<Pick<Session, 'status' | 'lastLine'>> & Partial<NamedSession>;

function rowOf(session: TmuxSession, now: number, home: string | null, known: readonly Known[]): TmuxRow {
  const at = Date.parse(session.activityAt);
  const quietMs = Number.isNaN(at) ? 0 : now - at;
  // (the TDZ session on it: the one the server named when it made this list — which may be a few
  // seconds old — or the one that IS this tmux session; what that session is doing is known live)
  const own = known.find((s) => s.id === session.sessionId) ?? known.find((s) => s.tmux?.role === 'launch' && s.tmux.name === session.name);
  // a window onto somebody's tmux session, with nothing better than "tmux · work" to call it, stays "work"
  const called = own?.name !== undefined && (own.tmux?.role === 'launch' || own.named || own.title) ? { ...own, name: own.name } : null;
  return {
    session,
    name: called ? sessionName(called) : session.name,
    byline: called ? [called.tmux?.role === 'launch' ? sessionByline(called) : null, session.name].filter(Boolean).join(' · ') : '',
    windows: count(session.windows, 'window'),
    clients: session.clients > 0 ? count(session.clients, 'client') : '',
    where: displayPath(session.cwd, home),
    command: session.command,
    activity: quietMs < ACTIVE_MS ? 'active' : 'quiet ' + formatQuiet(quietMs),
    opens: session.sessionId ?? own?.id ?? null,
    detached: own !== undefined && own.tmux?.role === 'launch' && isTmuxDetached({ tmux: own.tmux, status: own.status ?? 'running', lastLine: own.lastLine ?? '' }),
  };
}

/**
 * The list as drawn. Ordered by name, as `tmux ls` does — by activity the rows would trade
 * places under the finger every few seconds.
 */
export function tmuxView(sessions: readonly TmuxSession[], now: number, home: string | null, known: readonly Known[] = []): TmuxView {
  const rows = [...sessions].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((s) => rowOf(s, now, home, known));
  const isMirror = (row: TmuxRow) => row.session.byTdz && row.opens !== null;
  return { rows: rows.filter((r) => !isMirror(r)), mirrored: rows.filter(isMirror) };
}

/** Keeps the previous list object when a poll brought nothing new, so nothing is redrawn. */
export function sameTmuxList(a: readonly TmuxSession[], b: readonly TmuxSession[]): boolean {
  return a.length === b.length && a.every((s, i) => JSON.stringify(s) === JSON.stringify(b[i]));
}

/** "tmux 3.5a at /opt/homebrew/bin/tmux · prefix C-b" (the person's own prefix key, when tmux said), or why TDZ has no tmux to use. */
export function tmuxStatusLine(status: TmuxStatus): string {
  if (!status.available) return 'tmux is not available — ' + (status.reason || "it was not found on your login shell's PATH");
  // `tmux -V` says "tmux 3.5a"; a bare version number gets the name in front
  const version = status.version === null ? 'tmux' : /^tmux/i.test(status.version) ? status.version : 'tmux ' + status.version;
  return version + (status.path ? ' at ' + status.path : '') + (status.prefix ? ' · prefix ' + status.prefix : '');
}
