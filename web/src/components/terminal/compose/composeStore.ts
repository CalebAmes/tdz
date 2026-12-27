// Drafts and sent-message history of the compose bar, per session, kept in localStorage so
// that switching sessions, reloading or losing the connection never loses a message.
// Pure functions over a plain record plus a thin load/save, so it is unit-tested without a
// browser (composeStore.test.ts). One storage key for all sessions: ended sessions' entries
// are pruned by age instead of piling up under keys nobody removes.

/** A message in the history: sent, or kept there so it is not lost (see withKept). */
export type HistoryEntry = { text: string; note?: 'unsent' | 'draft' };

export type SessionCompose = {
  draft: string;
  /** Messages sent from this device (and kept ones), newest first. */
  history: HistoryEntry[];
  /** Last change (ms since epoch): the least recently used sessions are dropped first. */
  touched: number;
};
export type ComposeData = Record<string, SessionCompose>;

/** Minimal Storage: what load/save need (localStorage, or a stand-in in tests). */
export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

export const STORAGE_KEY = 'tdz.compose';
export const HISTORY_MAX = 30;
export const SESSIONS_MAX = 40;

const EMPTY: SessionCompose = { draft: '', history: [], touched: 0 };

export function entryFor(data: ComposeData, sessionId: string): SessionCompose {
  return data[sessionId] ?? EMPTY;
}

/** Keeps the SESSIONS_MAX most recently touched sessions. */
function pruned(data: ComposeData): ComposeData {
  const ids = Object.keys(data);
  if (ids.length <= SESSIONS_MAX) return data;
  const keep = ids.sort((a, b) => (data[b]?.touched ?? 0) - (data[a]?.touched ?? 0)).slice(0, SESSIONS_MAX);
  return Object.fromEntries(keep.map((id) => [id, data[id] as SessionCompose]));
}

export function withDraft(data: ComposeData, sessionId: string, draft: string, now: number): ComposeData {
  const entry = entryFor(data, sessionId);
  if (entry.draft === draft) return data;
  return pruned({ ...data, [sessionId]: { ...entry, draft, touched: now } });
}

function withOnTop(history: HistoryEntry[], top: HistoryEntry): HistoryEntry[] {
  return [top, ...history.filter((e) => e.text !== top.text)].slice(0, HISTORY_MAX);
}

/**
 * The message reached the session: it goes to the top of the history (once), and the draft is
 * cleared if it still is that message (not if something new has been written meanwhile).
 */
export function withSent(data: ComposeData, sessionId: string, message: string, now: number): ComposeData {
  const entry = entryFor(data, sessionId);
  const history = message.trim() === '' ? entry.history : withOnTop(entry.history, { text: message });
  const draft = entry.draft === message ? '' : entry.draft;
  return pruned({ ...data, [sessionId]: { draft, history, touched: now } });
}

/**
 * Puts text into the history without it having been sent: a message that did not get through
 * while the box already holds something new ("unsent"), or a draft that a pick from the history
 * is about to replace ("draft"). A draft already in the history (sent before, or kept) is
 * left as it is: only text that exists nowhere else is flagged, and nothing is listed twice.
 */
export function withKept(data: ComposeData, sessionId: string, text: string, note: 'unsent' | 'draft', now: number): ComposeData {
  if (text.trim() === '') return data;
  const entry = entryFor(data, sessionId);
  if (note === 'draft' && entry.history.some((e) => e.text === text)) return data;
  return pruned({ ...data, [sessionId]: { ...entry, history: withOnTop(entry.history, { text, note }), touched: now } });
}

/** A kept (draft / unsent) entry was picked back into the box: it is no longer kept in the history. Sent entries stay. */
export function withTaken(data: ComposeData, sessionId: string, text: string, now: number): ComposeData {
  const entry = entryFor(data, sessionId);
  const history = entry.history.filter((e) => !(e.note && e.text === text));
  if (history.length === entry.history.length) return data;
  return pruned({ ...data, [sessionId]: { ...entry, history, touched: now } });
}

/**
 * A restarted session gets a new id; its draft and history go with it (the draft that could
 * not be sent because the session had ended is exactly what the person wants to send next).
 */
export function withMoved(data: ComposeData, fromId: string, toId: string, now: number): ComposeData {
  const from = data[fromId];
  if (!from || fromId === toId) return data;
  const { [fromId]: _moved, ...rest } = data;
  return pruned({ ...rest, [toId]: { ...from, touched: now } });
}

function parseEntry(value: unknown): HistoryEntry | null {
  if (typeof value === 'string') return { text: value }; // the first format: plain strings
  const e = value as Partial<HistoryEntry> | null;
  if (typeof e !== 'object' || e === null || typeof e.text !== 'string') return null;
  return e.note === 'unsent' || e.note === 'draft' ? { text: e.text, note: e.note } : { text: e.text };
}

/** Reads whatever is stored; anything malformed (an older format, a hand edit) counts as empty. */
export function parseCompose(raw: string | null): ComposeData {
  if (!raw) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const data: ComposeData = {};
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    const e = entry as Partial<SessionCompose> | null;
    if (typeof e !== 'object' || e === null) continue;
    data[id] = {
      draft: typeof e.draft === 'string' ? e.draft : '',
      history: Array.isArray(e.history) ? e.history.map(parseEntry).filter((m): m is HistoryEntry => m !== null).slice(0, HISTORY_MAX) : [],
      touched: typeof e.touched === 'number' ? e.touched : 0,
    };
  }
  return data;
}

export function loadCompose(store: KeyValueStore): ComposeData {
  try {
    return parseCompose(store.getItem(STORAGE_KEY));
  } catch {
    return {}; // storage blocked
  }
}

/**
 * Read, change, write back. Always starting from what is stored now, so another tab's drafts
 * for other sessions are not overwritten with an old copy.
 */
export function updateCompose(store: KeyValueStore, change: (data: ComposeData) => ComposeData): ComposeData {
  const before = loadCompose(store);
  const after = change(before);
  if (after !== before) {
    try {
      store.setItem(STORAGE_KEY, JSON.stringify(after));
    } catch {
      // full or blocked: the text still lives in the compose bar until the page goes
    }
  }
  return after;
}
