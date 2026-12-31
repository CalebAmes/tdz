// Telling the person that a session wants them: which changes of the session list are worth a word
// (a session starts to need them, finishes its turn, ends), and what the tab's title says
// meanwhile. Pure: the toasts, browser notifications and the sound are made from this by
// components/signals/. The words themselves are shared/notices.ts — the server's push messages
// use the same ones.
import type { Session, Settings } from '../../../shared/api.ts';
import { noticeFor } from '../../../shared/notices.ts';
import type { NoticeEvent } from '../../../shared/notices.ts';
import { sessionByline } from '../../../shared/session-name.ts';
import { isTmuxDetached, liveAttention } from './sessionState.ts';

export type SignalEvent = {
  kind: NoticeEvent;
  /** The session as it was when it happened. */
  session: Session;
};

const isAlive = (s: Session) => s.status === 'running' || s.status === 'starting';

/**
 * What happened between two session lists that the person may want to hear about. One event
 * per new attention — told apart by its kind and the moment it began, so the same pending
 * question is never announced twice, while a question answered and asked again is — and one
 * when a live session (or one that ran on in tmux, detached) ends. A session seen for the first time is compared with "nothing was
 * said": it can need the person, but it cannot have just ended.
 */
export function signalEvents(prev: readonly Session[], next: readonly Session[]): SignalEvent[] {
  const before = new Map(prev.map((s) => [s.id, s]));
  const events: SignalEvent[] = [];
  for (const session of next) {
    const old = before.get(session.id);
    const said = liveAttention(session);
    const saidBefore = old ? liveAttention(old) : null;
    if (said && (saidBefore?.kind !== said.kind || saidBefore.at !== said.at)) {
      events.push({ kind: said.kind, session });
    } else if (old && (isAlive(old) || isTmuxDetached(old)) && !isAlive(session) && !isTmuxDetached(session)) {
      // (a tmux client that let go is not an ending: what ran in it still runs — until the
      // server finds its tmux session gone: then it has ended, and that is the news)
      events.push({ kind: 'exited', session });
    }
  }
  return events;
}

/** What an event is remembered by: the attention's kind and the moment it began; an ending is an ending. */
const eventMark = ({ kind, session }: SignalEvent) => (kind === 'exited' ? 'exited' : kind + ' ' + (session.attention?.at ?? ''));

/**
 * The events that have not been announced yet, remembering them in `announced` (session id →
 * the last event said about it). The same attention is never said twice, whatever the list did
 * in between — a question that vanishes from the list for a moment and returns with the moment
 * it began unchanged is the same question.
 */
export function unannounced(events: readonly SignalEvent[], announced: Map<string, string>): SignalEvent[] {
  return events.filter((event) => {
    const mark = eventMark(event);
    if (announced.get(event.session.id) === mark) return false;
    announced.set(event.session.id, mark);
    return true;
  });
}

/**
 * Attentions that stand as before but whose words changed: the screen showed the question first
 * and the hook said what it is about a moment later. Not news — but what was already said about
 * it (a toast, a notification) should carry the words.
 */
export function rewordedEvents(prev: readonly Session[], next: readonly Session[]): SignalEvent[] {
  const before = new Map(prev.map((s) => [s.id, s]));
  const events: SignalEvent[] = [];
  for (const session of next) {
    const old = before.get(session.id);
    const said = liveAttention(session);
    const saidBefore = old ? liveAttention(old) : null;
    if (said && saidBefore && saidBefore.kind === said.kind && saidBefore.at === said.at && saidBefore.message !== said.message) events.push({ kind: said.kind, session });
  }
  return events;
}

/** Did the person ask to be told about this kind of event (Settings.notify)? */
export function wanted(kind: NoticeEvent, notify: Settings['notify']): boolean {
  return kind === 'needs-input' ? notify.needsInput : kind === 'turn-done' ? notify.turnDone : notify.exited;
}

/**
 * One line for a toast: "migrate-db needs you — Claude needs your permission to use Bash". The
 * notice's stand-in sentence ("It is asking something.") is left out: the headline says as much.
 */
export function signalLine({ kind, session }: SignalEvent): string {
  const notice = noticeFor(session, kind);
  const hasWords = kind === 'exited' || (session.attention?.kind === kind && session.attention.message !== '');
  const words = hasWords ? notice.body : sessionByline(session);
  return words ? notice.title + ' — ' + words : notice.title;
}

/**
 * The path inside the app that an address names, or null when it leads anywhere else. Addresses
 * arrive from outside the page (a push message by way of the service worker), and "starts with
 * a slash" is not proof: "//host", "/\\host" and a slash followed by a tab and another slash all
 * name another site. So the address is resolved the way the browser would and must land on our
 * own origin; only its path, query and fragment are passed on.
 */
export function inAppPath(address: unknown, origin: string): string | null {
  if (typeof address !== 'string') return null;
  let url: URL;
  try {
    url = new URL(address, origin);
  } catch {
    return null;
  }
  return url.origin === origin ? url.pathname + url.search + url.hash : null;
}

/** The tab's title with the number of sessions that need the person in front: "(2) TDZ // Sessions". */
export function titleWithCount(title: string, needsYou: number): string {
  return needsYou > 0 ? '(' + needsYou + ') ' + title : title;
}

// ---- may this browser show notifications? ----

export type NotifyState =
  | 'unsupported' // this browser has no notifications for a web page (an iPhone outside the Home Screen app, an old browser)
  | 'push-only' // it shows notifications only from a service worker (Chrome on Android): push covers it, the page cannot
  | 'insecure' // it has them, but only on https (or localhost)
  | 'blocked' // the person (or a policy) said no; only the browser's own settings can change that
  | 'ask' // not decided yet: a click can ask
  | 'granted';

export function notifyState(env: { hasNotification: boolean; secure: boolean; permission: string | null; android: boolean }): NotifyState {
  // browsers hide or cripple the API on plain http; say that rather than "not available"
  if (!env.secure) return 'insecure';
  if (!env.hasNotification) return 'unsupported';
  // Android's browsers refuse "new Notification" whatever the permission says
  if (env.android) return 'push-only';
  if (env.permission === 'granted') return 'granted';
  return env.permission === 'denied' ? 'blocked' : 'ask';
}
