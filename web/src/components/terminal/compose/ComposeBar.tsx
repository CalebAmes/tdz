import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import type { Delivery } from '../attach.ts';
import { usePress } from '../keybar/usePress.ts';
import type { HistoryEntry } from './composeStore.ts';
import { useComposeDraft } from './useComposeDraft.ts';
import './ComposeBar.css';

export type ComposeBarProps = {
  sessionId: string;
  /** "claude", for the placeholder. */
  agent: string;
  /** Nothing can be sent right now (link down, session ended): SEND is off, the text stays. */
  blocked: boolean;
  /**
   * Send the text; submit = press Enter after it (else it only lands in the program's input).
   * Returns "asking" at once, sending nothing, when the agent is asking something and `anyway`
   * is not set (see shared/asking.ts); else resolves how the delivery went. `onLateConfirm` runs
   * if a delivery reported as failed is confirmed after all.
   */
  onSend: (text: string, submit: boolean, anyway: boolean, onLateConfirm: () => void) => Promise<Delivery> | 'asking';
  /** Does the screen show the agent asking something right now? */
  isAsking: () => boolean;
  /** What to tell the person above the bars, or null. */
  onNotice: (notice: ComposeNotice | null) => void;
  /** Enter sends (desktop). Otherwise Enter is a line break and only the button sends (phones). */
  enterSends: boolean;
  /** The sticky Ctrl is on: the next typed character is a control key for the terminal, not text. */
  ctrlArmed: boolean;
  onCtrlChar: (ch: string) => void;
  /** How much taller than one line the box is now, in px (the terminal makes room without resizing). */
  onGrow: (px: number) => void;
  /** Set while the box is there: puts text into it, at the caret when the box has the focus, else at the end (the Paste key). */
  insert: RefObject<((text: string) => void) | null>;
};

const PROSE_KEY = 'tdz.compose.prose';

function storedProse(): boolean {
  try {
    return localStorage.getItem(PROSE_KEY) !== 'off';
  } catch {
    return true;
  }
}

const clockIcon = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
    <path d="M12 7v5l3 2M4 12a8 8 0 1 0 2.3-5.7M4 4v3h3" />
  </svg>
);

export type ComposeNotice = {
  text: string;
  tone: 'warn' | 'error';
  action?: { label: string; run: () => void };
};

/** While "the agent is asking something" is up, the screen is looked at again this often: the question may be answered from the key bar or the terminal. */
const ASKING_RECHECK_MS = 300;

/** Where the last message stands; everything but idle and sending is also said above the bars. */
type SendState = 'idle' | 'sending' | 'restored' | 'kept' | 'asking' | 'inserted';
const NOTICE_TEXT: Record<Exclude<SendState, 'idle' | 'sending'>, Omit<ComposeNotice, 'action'>> = {
  // "not confirmed", not "not sent": a stalled link may still deliver it (then the notice goes)
  restored: { text: 'Not confirmed — it may not have arrived', tone: 'error' },
  kept: { text: 'Not confirmed — kept in the history', tone: 'error' },
  asking: { text: 'The agent is asking something — answer with the arrow keys, ⏎ or Esc ·', tone: 'warn' },
  inserted: { text: 'Sent without Enter — the agent is asking something; press ⏎ when ready', tone: 'warn' },
};

/**
 * A text box for writing a whole message in peace, then sending it to the terminal in one go
 * (see sendPlan.ts). The primary input on phones; optional on desktop. The draft and the
 * sent messages are kept per session (useComposeDraft.ts).
 */
export function ComposeBar({ sessionId, agent, blocked, onSend, isAsking, onNotice, enterSends, ctrlArmed, onCtrlChar, onGrow, insert }: ComposeBarProps) {
  const draft = useComposeDraft(sessionId);
  const { text, history } = draft;
  const [state, setState] = useState<SendState>('idle');
  /** The message the "not confirmed" notice is about. */
  const unconfirmed = useRef<string | null>(null);
  const setText = (next: string) => {
    if (state !== 'idle' && state !== 'sending') setState('idle'); // the notice has been read
    draft.setText(next);
  };
  const [prose, setProse] = useState(storedProse);
  const [showHistory, setShowHistory] = useState(false);
  /** Desktop: ↑ / ↓ in an empty box walk through the history; -1 = not walking. */
  const recall = useRef(-1);
  const box = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const canSend = !blocked;

  // The box empties at once; the message counts as sent only when the session confirms it.
  // Not confirmed (link dropped, server stalled), it comes back into the box, or into the
  // history if something new has been written meanwhile. Never sent again by itself.
  // With a question on the agent's screen a message is not sent at all (its Enter would
  // answer the question) unless the person says so: SEND ANYWAY.
  function send(submit: boolean, anyway = false) {
    if (!canSend || state === 'sending') return;
    const message = text;
    recall.current = -1;
    if (message.trim() === '') {
      if (submit) void onSend('', true, true, () => {}); // just Enter, as the ⏎ key: nothing to keep or restore
      return;
    }
    const sending = onSend(message, submit, anyway, () => {
      // it did arrive: undo the "not confirmed" (the box is cleared only if it still holds just that)
      draft.lateDelivered(message);
      if (unconfirmed.current === message) {
        unconfirmed.current = null;
        setState((s) => (s === 'restored' || s === 'kept' ? 'idle' : s));
      }
    });
    if (sending === 'asking') {
      setState('asking');
      return;
    }
    draft.sending(message);
    setState('sending');
    void sending.then((outcome) => {
      if (outcome === 'failed') {
        unconfirmed.current = message;
        setState(draft.failed(message));
        return;
      }
      draft.delivered(message); // inserted counts too: it is in the agent's input box
      setState(outcome === 'inserted' ? 'inserted' : 'idle');
    });
  }
  const sendAnyway = useRef(() => send(true, true));
  sendAnyway.current = () => send(true, true);

  useEffect(() => {
    if (state === 'idle' || state === 'sending') onNotice(null);
    else onNotice({ ...NOTICE_TEXT[state], ...(state === 'asking' ? { action: { label: 'Send anyway', run: () => sendAnyway.current() } } : {}) });
  }, [state, onNotice]);
  useEffect(() => () => onNotice(null), [onNotice]);

  // "The agent is asking something" is only true while it is: once the question has left the
  // screen (answered with the keys, declined, timed out) the notice goes and SEND sends again.
  useEffect(() => {
    if (state !== 'asking') return;
    const timer = window.setInterval(() => {
      if (!isAsking()) setState('idle');
    }, ASKING_RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [state, isAsking]);

  // Grow with the text up to the CSS max-height, then scroll inside.
  const lastGrow = useRef(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const style = getComputedStyle(el);
    const frame = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    const oneLine = parseFloat(style.lineHeight) + frame;
    el.style.height = 'auto';
    const height = Math.min(el.scrollHeight + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth), parseFloat(style.maxHeight) || Infinity);
    el.style.height = height + 'px';
    const grow = Math.max(0, Math.round(height - oneLine));
    if (grow !== lastGrow.current) {
      lastGrow.current = grow;
      onGrow(grow);
    }
  }, [text, onGrow]);
  useEffect(() => () => onGrow(0), [onGrow]);

  const caret = useRef<number | null>(null);
  useImperativeHandle(insert, () => (added: string) => {
    const el = box.current;
    const [from, to] = el && el === document.activeElement ? [el.selectionStart, el.selectionEnd] : [text.length, text.length];
    recall.current = -1;
    caret.current = from + added.length;
    setText(text.slice(0, from) + added + text.slice(to));
  });
  useLayoutEffect(() => {
    if (caret.current === null) return;
    box.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [text]);

  // With the sticky Ctrl on, the next character typed goes to the terminal as a control key.
  const ctrl = useRef({ ctrlArmed, onCtrlChar });
  ctrl.current = { ctrlArmed, onCtrlChar };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onBeforeInput = (event: InputEvent) => {
      if (!ctrl.current.ctrlArmed || event.inputType !== 'insertText' || !event.data || event.data.length !== 1) return;
      event.preventDefault();
      ctrl.current.onCtrlChar(event.data);
    };
    el.addEventListener('beforeinput', onBeforeInput);
    return () => el.removeEventListener('beforeinput', onBeforeInput);
  }, []);

  // the history list closes when the person touches anything else
  useEffect(() => {
    if (!showHistory) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setShowHistory(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [showHistory]);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return; // an IME is still composing
    if (event.key === 'Enter') {
      const force = event.ctrlKey || event.metaKey;
      if (force || (enterSends && !event.shiftKey)) {
        event.preventDefault();
        send(!event.altKey);
      }
      return;
    }
    if (!enterSends || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    // walk the history, but only while the box is empty or shows an entry from it unchanged
    const walking = text === '' || (recall.current >= 0 && history[recall.current]?.text === text);
    if (!walking) return;
    const next = recall.current + (event.key === 'ArrowUp' ? 1 : -1);
    if (next >= history.length || next < -1) return;
    event.preventDefault();
    recall.current = next;
    setText(next === -1 ? '' : (history[next]?.text ?? ''));
  }

  function toggleProse() {
    const next = !prose;
    setProse(next);
    try {
      localStorage.setItem(PROSE_KEY, next ? 'on' : 'off');
    } catch {
      // not remembered
    }
  }

  const sendPress = usePress({ onPress: () => send(true), onLongPress: () => send(false), disabled: !canSend || state === 'sending' });
  const historyPress = usePress({ onPress: () => setShowHistory((s) => !s), disabled: history.length === 0 });
  const prosePress = usePress({ onPress: toggleProse });

  return (
    <div className="compose" ref={root}>
      <div className="compose__row">
        <button type="button" className="compose__tool" aria-label="Sent messages" title="Sent messages" aria-expanded={showHistory} {...historyPress}>
          {clockIcon}
        </button>
        <textarea
          ref={box}
          className="compose__text"
          rows={1}
          value={text}
          onChange={(event) => {
            recall.current = -1;
            setText(event.target.value);
          }}
          onKeyDown={onKeyDown}
          placeholder={'Message ' + agent}
          aria-label={'Message to ' + agent}
          enterKeyHint={enterSends ? 'send' : 'enter'}
          autoCapitalize={prose ? 'sentences' : 'off'}
          autoCorrect={prose ? 'on' : 'off'}
          spellCheck={prose}
          autoComplete="off"
        />
        <button
          type="button"
          className={'compose__tool compose__prose' + (prose ? ' compose__prose--on' : '')}
          aria-pressed={prose}
          aria-label={prose ? 'Autocorrect on (for prose): tap to turn off for commands' : 'Autocorrect off: tap to turn on'}
          title={prose ? 'Autocorrect and capitals on' : 'Autocorrect and capitals off'}
          {...prosePress}
        >
          Aa
        </button>
        <button
          type="button"
          className="compose__send"
          aria-label={'Send to ' + agent + '. Hold to insert without Enter'}
          title={enterSends ? 'Send (Enter) · Alt+Enter or hold: insert without Enter' : 'Send · hold: insert without Enter'}
          {...sendPress}
        >
          <span className="compose__send-label">{state === 'sending' ? 'Sending' : 'Send'}</span>
          <span className="compose__send-held">Insert</span>
        </button>
      </div>
      {showHistory && history.length > 0 && <HistoryList history={history} onPick={(entry) => {
            // what is in the box is not thrown away: it goes into the history as a draft
            if (text.trim() !== '' && text !== entry.text) draft.keepDraft(text);
            if (entry.note) draft.taken(entry.text); // back in the box, no longer kept in the list
            setText(entry.text);
            setShowHistory(false);
          }} />}
    </div>
  );
}

const NOTE_LABEL = { unsent: 'Not sent', draft: 'Draft' } as const;

function HistoryItem({ entry, onPick }: { entry: HistoryEntry; onPick: (entry: HistoryEntry) => void }) {
  const press = usePress({ onPress: () => onPick(entry) });
  return (
    <li>
      <button type="button" className="compose__past" {...press}>
        {entry.note && <span className="compose__past-note">{NOTE_LABEL[entry.note]}</span>}
        {entry.text}
      </button>
    </li>
  );
}

/** Gap kept between the list and the top of the terminal (the header stays reachable). */
const HISTORY_TOP_GAP_PX = 8;

/**
 * Sent messages, newest at the bottom next to the box; a pick puts one back into the box.
 * The list opens upwards over the terminal and never higher than the terminal's top edge,
 * however little room the keyboard leaves.
 */
function HistoryList({ history, onPick }: { history: HistoryEntry[]; onPick: (entry: HistoryEntry) => void }) {
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const fit = () => {
      const top = el.closest('.sview')?.querySelector('.term')?.getBoundingClientRect().top ?? 0;
      el.style.maxHeight = Math.max(0, el.getBoundingClientRect().bottom - top - HISTORY_TOP_GAP_PX) + 'px';
      el.scrollTop = el.scrollHeight;
    };
    fit();
    window.visualViewport?.addEventListener('resize', fit);
    return () => window.visualViewport?.removeEventListener('resize', fit);
  }, []);
  return (
    <ul className="compose__history" aria-label="Sent messages" ref={list}>
      {[...history].reverse().map((entry, i) => (
        <HistoryItem key={history.length - i} entry={entry} onPick={onPick} />
      ))}
    </ul>
  );
}
