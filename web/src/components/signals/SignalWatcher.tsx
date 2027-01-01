// The part of the app that tells the person a session wants them, wherever they are in it:
//   - the tab: "(2) TDZ …" and a red dot on its icon while sessions need them;
//   - a toast with GO when it happens on another page than the one they are looking at;
//   - a browser notification when the tab is in the background (after NOTIFY ME on the System page);
//   - a soft tick, when they turned the sound on.
// Which events count is Settings.notify. Draws nothing itself. Also the one writer of document.title.
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Session } from '../../../../shared/api.ts';
import { noticeFor } from '../../../../shared/notices.ts';
import type { Notice } from '../../../../shared/notices.ts';
import { readDevicePref, useDevicePref } from '../../lib/devicePrefs.ts';
import { setFaviconDot } from '../../lib/favicon.ts';
import { inAppPath, rewordedEvents, signalEvents, signalLine, titleWithCount, unannounced, wanted } from '../../lib/notify.ts';
import type { SignalEvent } from '../../lib/notify.ts';
import { attentionCounts, deriveDisplay, liveAttention } from '../../lib/sessionState.ts';
import { armTick, playTick } from '../../lib/tick.ts';
import { useServerSettings } from '../../stores/settings.tsx';
import { useSessions } from '../../stores/sessions.tsx';
import { iconFolder } from '../../../../shared/themes.ts';
import { shownTheme } from '../../hooks/useTheme.ts';
import { lookOf } from '../sessionLook.ts';
import { useToaster } from '../Toaster.tsx';
import type { ToastInput, ToastTone } from '../Toaster.tsx';
import { readNotifyState } from './device.ts';

/** A slip about a session that needs the person stays longer than an ordinary one (and goes when it is answered). */
const NEEDS_TOAST_MS = 12_000;

const toastKey = (sessionId: string) => 'signal-' + sessionId;

function toneOf(event: SignalEvent): ToastTone {
  if (event.kind === 'needs-input') return 'needs';
  if (event.kind === 'turn-done') return 'turn';
  return deriveDisplay(event.session, Date.now()).ending === 'failed' ? 'error' : 'info';
}

/** The slip for an event: the session's own light, the line, and GO. */
function toastFor(event: SignalEvent, go: (url: string) => void): ToastInput {
  const { session } = event;
  return {
    key: toastKey(session.id),
    text: signalLine(event),
    tone: toneOf(event),
    light: lookOf(deriveDisplay(session, Date.now())).light,
    ms: event.kind === 'needs-input' ? NEEDS_TOAST_MS : undefined,
    action: { label: 'Go', onSelect: () => go(noticeFor(session, event.kind).url) },
  };
}

/** Is what the event said still so? A question answered meanwhile is not worth a slip any more; an ending stays an ending. */
function stillTrue(event: SignalEvent, sessions: readonly Session[]): boolean {
  const now = sessions.find((s) => s.id === event.session.id);
  if (!now) return false;
  if (event.kind === 'exited') return true;
  const said = liveAttention(now);
  return said?.kind === event.kind && said.at === event.session.attention?.at;
}

/**
 * Shows a browser notification; a click brings the tab forward and opens the url. Answers with
 * it so it can be taken down later; null when the browser refused after all.
 */
function postNotice(notice: Notice, go: (url: string) => void): Notification | null {
  try {
    const shown = new Notification(notice.title, { body: notice.body, tag: notice.tag, icon: iconFolder(shownTheme()) + 'icon-192.png' });
    shown.onclick = () => {
      window.focus();
      go(notice.url);
      shown.close();
    };
    return shown;
  } catch {
    return null; // the tab's title and icon, and the toast on return, still say it
  }
}

export type SignalWatcherProps = {
  /** The tab's title without the count (App knows the page). */
  title: string;
  /** The session whose terminal is on screen, if one is: it needs no toast of its own. */
  openSessionId: string | null;
};

export function SignalWatcher({ title, openSessionId }: SignalWatcherProps) {
  const { sessions, loaded, link, stopRequestedAt } = useSessions();
  const { settings } = useServerSettings();
  const toaster = useToaster();
  const navigate = useNavigate();
  const sound = useDevicePref('tdz.signal.sound') === '1';

  // ---- the tab ----
  // while the server is out of reach nobody can vouch for the count
  const needsYou = link === 'offline' ? 0 : attentionCounts(sessions).needsYou;
  useEffect(() => {
    document.title = titleWithCount(title, needsYou);
  }, [title, needsYou]);
  const dot = needsYou > 0;
  useEffect(() => {
    setFaviconDot(dot);
  }, [dot]);
  // leaving the app's tree (never, in practice): the tab gets its plain icon back
  useEffect(() => () => setFaviconDot(false), []);

  // ---- the sound: browsers allow it only after a gesture, so be ready for the next one ----
  useEffect(() => {
    if (sound) armTick();
  }, [sound]);

  // What the handlers below need when they run later (a slip's GO, a notification clicked, the tab shown again).
  const latest = useRef({ sessions, openSessionId, settings, navigate, toaster });
  latest.current = { sessions, openSessionId, settings, navigate, toaster };
  const go = useRef((url: string) => latest.current.navigate(url)).current;

  // ---- a tap on a push notification: the service worker asks the open window to go there ----
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { t?: unknown; url?: unknown } | null;
      // the worker checked the address already; it is checked again here because this is where it is followed
      const path = data?.t === 'tdz-open' ? inAppPath(data.url, window.location.origin) : null;
      if (path !== null) go(path);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [go]);

  // ---- what changed in the list ----
  /** What happened while the tab was hidden, to be said when it is looked at again. */
  const missed = useRef<SignalEvent[]>([]);
  /** The last event said about each session: the same attention is never announced twice (see `unannounced`). */
  const announced = useRef(new Map<string, string>());
  /** Sessions the person stopped from this browser: their ending is no news to them. (The store forgets a stop request the moment the session ends, so it is noted here while it stands.) */
  const stoppedHere = useRef(new Set<string>());
  useEffect(() => {
    for (const id of stopRequestedAt.keys()) stoppedHere.current.add(id);
  }, [stopRequestedAt]);

  // The session on screen needs no slip: one that is up when its terminal is opened — by GO, a card, a row, a notification — goes.
  useEffect(() => {
    if (openSessionId === null) return;
    toaster.dismiss(toastKey(openSessionId));
    missed.current = missed.current.filter((e) => e.session.id !== openSessionId);
  }, [openSessionId, toaster]);
  /** Browser notifications of ours that are still up, by session: taken down when the session is answered. */
  const posted = useRef(new Map<string, Notification>());
  const previous = useRef<readonly Session[] | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const before = previous.current;
    previous.current = sessions;
    // the first list is how things are, not news
    if (before === null) return;
    const now = latest.current;

    // answered (or gone): what was said about it has done its work
    for (const old of before) {
      if (!liveAttention(old)) continue;
      const current = sessions.find((s) => s.id === old.id);
      if (current && liveAttention(current)) continue;
      now.toaster.dismiss(toastKey(old.id));
      posted.current.get(old.id)?.close();
      posted.current.delete(old.id);
    }

    // the words came after the question was seen: put them on what is already up about it
    for (const event of rewordedEvents(before, sessions)) {
      const id = event.session.id;
      now.toaster.reword(toastKey(id), signalLine(event));
      missed.current = missed.current.map((e) => (e.session.id === id ? event : e));
      if (posted.current.has(id)) {
        const shown = postNotice(noticeFor(event.session, event.kind), go);
        if (shown) posted.current.set(id, shown);
      }
    }

    // what the person did themselves is not news, and nothing is remembered about sessions that are gone
    const events = unannounced(signalEvents(before, sessions), announced.current).filter((event) => event.kind !== 'exited' || !stoppedHere.current.has(event.session.id));
    const alive = new Set(sessions.filter((s) => s.status === 'running' || s.status === 'starting').map((s) => s.id));
    for (const id of stoppedHere.current) if (!alive.has(id)) stoppedHere.current.delete(id);
    const present = new Set(sessions.map((s) => s.id));
    for (const id of announced.current.keys()) if (!present.has(id)) announced.current.delete(id);

    if (!now.settings) return;
    for (const event of events) {
      if (!wanted(event.kind, now.settings.notify)) continue;
      const visible = document.visibilityState === 'visible';
      // the person is looking at this very terminal
      if (visible && event.session.id === now.openSessionId) continue;
      if (readDevicePref('tdz.signal.sound') === '1') playTick();
      if (visible) {
        now.toaster.show(toastFor(event, go));
        continue;
      }
      missed.current = [...missed.current.filter((e) => e.session.id !== event.session.id), event];
      // a device with push turned on is told by the server; a second notification from the page would only buzz twice
      if (readDevicePref('tdz.signal.notify') === '1' && readDevicePref('tdz.push.device') === null && readNotifyState() === 'granted') {
        const id = event.session.id;
        posted.current.get(id)?.close();
        const shown = postNotice(noticeFor(event.session, event.kind), go);
        if (shown) posted.current.set(id, shown);
      }
    }
  }, [sessions, loaded, go]);

  // ---- back on the tab: say what happened meanwhile and is still so (a phone without push learns it here) ----
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const now = latest.current;
      const events = missed.current;
      missed.current = [];
      for (const event of events) {
        if (event.session.id !== now.openSessionId && stillTrue(event, now.sessions)) now.toaster.show(toastFor(event, go));
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [go]);

  return null;
}
