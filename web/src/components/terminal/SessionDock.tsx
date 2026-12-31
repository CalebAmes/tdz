import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { Delivery, TermHandle } from './attach.ts';
import { ComposeBar } from './compose/ComposeBar.tsx';
import type { ComposeNotice } from './compose/ComposeBar.tsx';
import { cleanMessage, isShortAnswer, planPaste, planSend } from './compose/sendPlan.ts';
import { agentIsAsking } from '../../../../shared/asking.ts';
import { getTmuxPane } from '../../api.ts';
import { useToast } from '../Toaster.tsx';
import { KeyBar } from './keybar/KeyBar.tsx';
import { usePress, usePressEchoGuard } from './keybar/usePress.ts';
import { afterCtrlUse, keySequence, tapCtrl, withCtrl } from './keys.ts';
import type { CtrlState, KeyId } from './keys.ts';
import { tmuxSequence } from './tmuxKeys.ts';
import type { TmuxKeyId } from './tmuxKeys.ts';
import type { DirectTyping } from './useDirectTyping.ts';

export type SessionDockProps = {
  sessionId: string;
  agent: string;
  handle: RefObject<TermHandle | null>;
  showKeys: boolean;
  showCompose: boolean;
  /** Why nothing can be sent now (link down, session ended), or null. An empty string blocks without a word (while attaching: the terminal says so). */
  blocked: string | null;
  ended: boolean;
  typing?: DirectTyping;
  enterSends: boolean;
  onGrow: (px: number) => void;
  onSelectText: () => void;
  /**
   * Set when the terminal is a tmux client: the key bar's tray gets tmux's keys, sent with this
   * prefix (null: tmux's default). The role decides whether "detach" is among them.
   */
  tmux?: { prefix: string | null; role: 'attach' | 'launch' };
};

/**
 * The input bars under a terminal: the key bar and the compose bar. Owns the sticky Ctrl,
 * which applies to the next key from any source: the key bar, the compose box, or typing
 * straight into the terminal.
 */
export function SessionDock({ sessionId, agent, handle, showKeys, showCompose, blocked, ended, typing, enterSends, onGrow, onSelectText, tmux }: SessionDockProps) {
  const [ctrl, setCtrl] = useState<CtrlState>('off');
  const [notice, setNotice] = useState<ComposeNotice | null>(null);
  // Where there is room for one bar only (a phone held sideways with its keyboard up, see
  // SessionView.css), this says which: the message box, or the keys in its place.
  const [row, setRow] = useState<'compose' | 'keys'>('compose');
  const armedAt = useRef(0);

  // The dock grows with the compose box and with a notice; the terminal is not resized for
  // either (its top slides out of view, see cursorInView.ts), so both heights are reported.
  const composeGrow = useRef(0);
  const noticeHeight = useRef(0);
  const onComposeGrow = useCallback(
    (px: number) => {
      composeGrow.current = px;
      onGrow(composeGrow.current + noticeHeight.current);
    },
    [onGrow],
  );
  const notices = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = notices.current;
    if (!el) return;
    const measure = () => {
      noticeHeight.current = el.offsetHeight;
      onGrow(composeGrow.current + noticeHeight.current);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
      noticeHeight.current = 0;
      onGrow(composeGrow.current);
    };
  }, [onGrow]);

  const send = useCallback((data: string) => handle.current?.sendInput(data), [handle]);

  function onCtrl() {
    const next = tapCtrl(ctrl, performance.now() - armedAt.current);
    if (next === 'armed') armedAt.current = performance.now();
    setCtrl(next);
  }

  function onKey(key: KeyId) {
    const modes = handle.current?.inputModes() ?? { applicationCursor: false, bracketedPaste: false };
    send(keySequence(key, modes, ctrl !== 'off'));
    if (ctrl !== 'off') setCtrl(afterCtrlUse(ctrl));
  }

  // tmux's keys are whole commands (its prefix and a key): the sticky Ctrl has no part in them
  function onTmuxKey(key: TmuxKeyId) {
    const bytes = tmuxSequence(key, tmux?.prefix ?? null);
    if (bytes !== null) send(bytes);
  }

  function onCtrlChar(ch: string) {
    send(withCtrl(ch));
    setCtrl(afterCtrlUse(ctrl));
  }

  // Typed straight into the terminal, the next character takes the sticky Ctrl too.
  useEffect(() => {
    const term = handle.current;
    if (!term || ctrl === 'off') return;
    term.setInputTransform((data) => {
      setCtrl(afterCtrlUse(ctrl));
      return withCtrl(data);
    });
    return () => term.setInputTransform(null);
  }, [ctrl, handle]);

  /** Does the bottom of the screen show the agent asking something right now? (False while there is no terminal to look at.) */
  const isAsking = useCallback(() => {
    const term = handle.current;
    return term !== null && agentIsAsking(term.screen());
  }, [handle]);

  // A message (not a short answer) followed by Enter is not sent while the agent shows a
  // question, and its Enter is held back if one appears on the way: the Enter would answer it.
  function onSend(text: string, submit: boolean, anyway: boolean, onLateConfirm: () => void): Promise<Delivery> | 'asking' {
    setCtrl('off'); // a Ctrl armed before SEND must not catch the next letter typed in the box
    const term = handle.current;
    if (!term) return Promise.resolve('failed');
    const guarded = submit && !anyway && !isShortAnswer(cleanMessage(text));
    if (guarded && isAsking()) return 'asking';
    return term.deliver(planSend(text, { bracketedPaste: term.inputModes().bracketedPaste, submit }), guarded ? isAsking : undefined, onLateConfirm);
  }

  const notify = useToast();
  const insertIntoBox = useRef<((text: string) => void) | null>(null);
  // Into the message box when it shows, else into the program: as a paste, and never with an Enter.
  async function onPaste() {
    if (typeof navigator.clipboard?.readText !== 'function') return notify('The clipboard can only be read over https. Hold a finger on the message box to paste there');
    let text: string;
    try {
      text = (await navigator.clipboard.readText()).replace(/\r\n?/g, '\n');
    } catch {
      return notify('Not pasted: the clipboard was not allowed');
    }
    if (cleanMessage(text) === '') return notify('There is no text on the clipboard', 'info');
    if (insertIntoBox.current) {
      insertIntoBox.current(text);
      setRow('compose');
      return;
    }
    const term = handle.current;
    if (!term) return;
    // A tmux client always takes a paste in brackets; whether the program in the pane does, only tmux
    // knows (it drops the brackets if not). It matters for several lines only.
    const { bracketedPaste } = term.inputModes();
    const safe = bracketedPaste && tmux && cleanMessage(text).includes('\n') ? await getTmuxPane(sessionId, 0).then((pane) => pane.bracketedPaste === true, () => false) : bracketedPaste;
    const steps = planPaste(text, safe);
    if (!steps) return notify('Not pasted: it has several lines, and each could run here as a command');
    if ((await term.deliver(steps)) === 'failed') notify('Not confirmed: the paste may not have arrived');
  }

  const swapPress = usePress({ onPress: () => setRow((r) => (r === 'compose' ? 'keys' : 'compose')) });
  // what a browser sends after a tap on one of the dock's keys lands on nothing else (a key under the finger by then, the terminal)
  usePressEchoGuard();

  if (!showCompose && (ended || !showKeys)) return null;
  const twoBars = showKeys && showCompose && !ended;
  return (
    // typing while the keys stand in for the message box brings the box back (what is typed must
    // be seen), and so does tapping into the box afresh (the keyboard coming up for it)
    <div
      className={'sview__dock' + (twoBars ? ' sview__dock--two' : '')}
      data-row={row}
      onInput={() => setRow('compose')}
      onFocus={(event) => {
        if (event.target instanceof HTMLTextAreaElement) setRow('compose');
      }}
    >
      {twoBars && (
        <button type="button" className="sview__swap" aria-label={row === 'compose' ? 'Show the terminal keys instead of the message box' : 'Back to the message box'} aria-pressed={row === 'keys'} {...swapPress}>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
            <path d={row === 'compose' ? 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10' : 'M4 5h16v10H9l-5 4zM8 9h8M8 12h5'} />
          </svg>
        </button>
      )}
      {showKeys && !ended && <KeyBar onKey={onKey} ctrl={ctrl} onCtrl={onCtrl} typing={typing} onSelectText={onSelectText} onPaste={typing && (() => void onPaste())} disabled={blocked !== null} tmux={tmux && { prefix: tmux.prefix, onKey: onTmuxKey, detachable: tmux.role === 'attach' }} />}
      {/* in the layout, not over the terminal: its bottom rows are where an agent draws the choices */}
      <div className="sview__notices" ref={notices}>
        {blocked ? <DockNotice notice={{ text: blocked, tone: 'warn' }} /> : notice && <DockNotice notice={notice} />}
      </div>
      {showCompose && (
        <ComposeBar
          sessionId={sessionId}
          agent={agent}
          blocked={blocked !== null}
          onSend={onSend}
          isAsking={isAsking}
          onNotice={setNotice}
          enterSends={enterSends}
          ctrlArmed={ctrl !== 'off'}
          onCtrlChar={onCtrlChar}
          onGrow={onComposeGrow}
          insert={insertIntoBox}
        />
      )}
    </div>
  );
}

/** A line of status above the compose box, maybe with one action. */
function DockNotice({ notice }: { notice: ComposeNotice }) {
  const press = usePress({ onPress: () => notice.action?.run() });
  return (
    <p className={'sview__notice sview__notice--' + notice.tone} role="status">
      {notice.text}
      {notice.action && (
        <button type="button" className="sview__notice-action" {...press}>
          {notice.action.label}
        </button>
      )}
    </p>
  );
}
