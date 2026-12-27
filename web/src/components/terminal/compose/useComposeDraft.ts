import { useCallback, useEffect, useRef, useState } from 'react';
import { entryFor, loadCompose, updateCompose, withDraft, withKept, withMoved, withSent, withTaken } from './composeStore.ts';
import type { ComposeData, HistoryEntry } from './composeStore.ts';

/** Typing writes the draft to storage at most this often (and always when the page goes away). */
const SAVE_AFTER_MS = 300;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export type ComposeDraft = {
  text: string;
  setText: (text: string) => void;
  /** Sent (and kept) messages, newest first. */
  history: HistoryEntry[];
  /** The message is on its way: the box empties, but storage keeps it as the draft until it is confirmed. */
  sending: (message: string) => void;
  /** The session has it: into the history, out of the draft. */
  delivered: (message: string) => void;
  /** It did not get through: back into the box if that is still empty ("restored"), else kept in the history flagged unsent ("kept"). */
  failed: (message: string) => 'restored' | 'kept';
  /** A message reported as failed was confirmed after all: out of the box (if it is still there as it was), into the history as sent. */
  lateDelivered: (message: string) => void;
  /** Keeps the text in the history as a draft (before a pick from the history replaces it). */
  keepDraft: (text: string) => void;
  /** A kept entry went back into the box: no longer kept in the history. */
  taken: (text: string) => void;
};

/**
 * The compose bar's text for one session, kept in localStorage (see composeStore.ts).
 * Storage is written even after the component is gone: a delivery may settle after the
 * person has switched sessions, and its outcome must still be recorded.
 */
export function useComposeDraft(sessionId: string): ComposeDraft {
  const [history, setHistory] = useState(() => {
    const store = storage();
    return entryFor(store ? loadCompose(store) : {}, sessionId).history;
  });
  const [text, setTextState] = useState(() => {
    const store = storage();
    return entryFor(store ? loadCompose(store) : {}, sessionId).draft;
  });
  const current = useRef(text);
  const unsaved = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const change = useCallback(
    (update: (data: ComposeData, now: number) => ComposeData) => {
      const store = storage();
      if (!store) return;
      setHistory(entryFor(updateCompose(store, (data) => update(data, Date.now())), sessionId).history);
    },
    [sessionId],
  );

  const save = useCallback(() => {
    window.clearTimeout(timer.current);
    const draft = unsaved.current;
    if (draft === null) return;
    unsaved.current = null;
    change((data, now) => withDraft(data, sessionId, draft, now));
  }, [change, sessionId]);

  useEffect(() => {
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [save]);

  const setText = useCallback(
    (next: string) => {
      current.current = next;
      setTextState(next);
      unsaved.current = next;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(save, SAVE_AFTER_MS);
    },
    [save],
  );

  const sending = useCallback(
    (message: string) => {
      window.clearTimeout(timer.current);
      unsaved.current = null;
      change((data, now) => withDraft(data, sessionId, message, now));
      current.current = '';
      setTextState('');
    },
    [change, sessionId],
  );

  const delivered = useCallback((message: string) => change((data, now) => withSent(data, sessionId, message, now)), [change, sessionId]);

  const failed = useCallback(
    (message: string): 'restored' | 'kept' => {
      if (current.current.trim() === '') {
        setText(message);
        return 'restored';
      }
      change((data, now) => withKept(data, sessionId, message, 'unsent', now));
      return 'kept';
    },
    [change, sessionId, setText],
  );

  const lateDelivered = useCallback(
    (message: string) => {
      if (current.current === message) setText('');
      save();
      change((data, now) => withSent(data, sessionId, message, now));
    },
    [change, save, sessionId, setText],
  );

  const keepDraft = useCallback((draft: string) => change((data, now) => withKept(data, sessionId, draft, 'draft', now)), [change, sessionId]);
  const taken = useCallback((picked: string) => change((data, now) => withTaken(data, sessionId, picked, now)), [change, sessionId]);

  return { text, setText, history, sending, delivered, failed, lateDelivered, keepDraft, taken };
}

/** Hands a session's draft and history on to the session that replaces it (restart). */
export function moveComposeDraft(fromId: string, toId: string): void {
  const store = storage();
  if (store) updateCompose(store, (data) => withMoved(data, fromId, toId, Date.now()));
}
