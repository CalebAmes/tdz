import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { CtrlState, KeyId } from '../keys.ts';
import { REPEATING } from '../keys.ts';
import { prefixBytes, prefixLabel } from '../tmuxKeys.ts';
import type { TmuxKeyId } from '../tmuxKeys.ts';
import type { DirectTyping } from '../useDirectTyping.ts';
import { usePress } from './usePress.ts';
import './KeyBar.css';

export type KeyBarProps = {
  /** A key was pressed (the dock adds Ctrl and the terminal's modes). */
  onKey: (key: KeyId) => void;
  ctrl: CtrlState;
  onCtrl: () => void;
  /** Typing straight into the terminal (phones): the keyboard key shows it and toggles it. Omitted on desktop. */
  typing?: DirectTyping;
  onSelectText: () => void;
  /** Paste from the clipboard (phones; a keyboard has its own way). Omitted: no such key. */
  onPaste?: () => void;
  /** Nothing can be sent right now (session ended, link down). */
  disabled: boolean;
  /**
   * The terminal is a tmux client: the tray gets tmux's own keys. `prefix` is the person's
   * prefix key as tmux names it (null: tmux's default, Ctrl-b).
   */
  tmux?: {
    prefix: string | null;
    onKey: (key: TmuxKeyId) => void;
    /** Offer "detach": false where detaching changes nothing (a session that is its tmux session gets a new client at once). */
    detachable: boolean;
  };
};

const icon = (d: string) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
    <path d={d} />
  </svg>
);
const ICONS = {
  up: icon('M12 19V5M6 11l6-6 6 6'),
  down: icon('M12 5v14M6 13l6 6 6-6'),
  left: icon('M19 12H5M11 6l-6 6 6 6'),
  right: icon('M5 12h14M13 6l6 6-6 6'),
  enter: icon('M19 5v8H6M10 9l-4 4 4 4'),
  backspace: icon('M9 6h11v12H9l-6-6zM12 9l5 6M17 9l-5 6'),
  more: icon('M5 12h.01M12 12h.01M19 12h.01'),
  keyboard: icon('M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10'),
};

type KeyDef = { id: KeyId; label: ReactNode; name: string };

/**
 * The row, in order of need: what answers an agent's question (a choice list: arrows, Enter,
 * Esc) comes first and fits even a 320px screen; rarer keys are further along.
 */
const MAIN_KEYS: (KeyDef | 'ctrl' | 'paste')[] = [
  { id: 'esc', label: 'Esc', name: 'Escape' },
  { id: 'up', label: ICONS.up, name: 'Up' },
  { id: 'down', label: ICONS.down, name: 'Down' },
  { id: 'enter', label: ICONS.enter, name: 'Enter' },
  'paste',
  'ctrl',
  { id: 'tab', label: 'Tab', name: 'Tab' },
  { id: 'left', label: ICONS.left, name: 'Left' },
  { id: 'right', label: ICONS.right, name: 'Right' },
  { id: 'ctrl-c', label: '^C', name: 'Control C' },
  { id: 'shift-tab', label: '⇧Tab', name: 'Shift Tab' },
  { id: 'slash', label: '/', name: 'Slash' },
  { id: 'ctrl-d', label: '^D', name: 'Control D' },
];
const MORE_KEYS: KeyDef[] = [
  { id: 'pageup', label: 'PgUp', name: 'Page up' },
  { id: 'pagedown', label: 'PgDn', name: 'Page down' },
  { id: 'home', label: 'Home', name: 'Home' },
  { id: 'end', label: 'End', name: 'End' },
  { id: 'backspace', label: ICONS.backspace, name: 'Backspace' },
  { id: 'delete', label: 'Del', name: 'Delete' },
];

/**
 * tmux takes a command as its prefix key and then one more key. The first key here sends the
 * prefix alone (any tmux command can follow from the keyboard); the others send the prefix and
 * the key in one tap, for the commands a phone needs: leave, change window, scroll back.
 */
const TMUX_KEYS: { id: 'detach' | 'previous-window' | 'next-window' | 'new-window'; label: string; name: string }[] = [
  { id: 'detach', label: 'detach', name: 'tmux: detach (the session keeps running)' },
  { id: 'previous-window', label: '‹ win', name: 'tmux: previous window' },
  { id: 'next-window', label: 'win ›', name: 'tmux: next window' },
  { id: 'new-window', label: '+ win', name: 'tmux: new window' },
];

function TmuxKey({ label, name, onPress, disabled, on = false }: { label: string; name: string; onPress: () => void; disabled: boolean; /** drawn held down: the mode it entered is on */ on?: boolean }) {
  const press = usePress({ onPress, disabled });
  return (
    <button type="button" className={'kkey kkey--tmux' + (on ? ' kkey--held' : '')} aria-label={name} title={name} aria-pressed={on || undefined} {...press}>
      {label}
    </button>
  );
}

function Key({ def, onKey, disabled }: { def: KeyDef; onKey: (key: KeyId) => void; disabled: boolean }) {
  const press = usePress({ onPress: () => onKey(def.id), repeat: REPEATING.has(def.id), disabled });
  return (
    <button type="button" className="kkey" aria-label={def.name} title={def.name} {...press}>
      {def.label}
    </button>
  );
}

function CtrlKey({ state, onCtrl, disabled }: { state: CtrlState; onCtrl: () => void; disabled: boolean }) {
  const press = usePress({ onPress: onCtrl, disabled });
  const title = state === 'locked' ? 'Ctrl locked: tap to release' : state === 'armed' ? 'Ctrl: applies to the next key (tap again quickly to lock)' : 'Ctrl, for the next key (double tap locks it)';
  return (
    <button type="button" className={'kkey kkey--mod kkey--' + state} aria-pressed={state !== 'off'} aria-label={title} title={title} {...press}>
      Ctrl
    </button>
  );
}

function ActionKey({ className, label, title, pressed, onPress, onClickOnly, disabled }: { className: string; label: ReactNode; title: string; pressed?: boolean; onPress: () => void; onClickOnly?: boolean; disabled?: boolean }) {
  const press = usePress({ onPress, onClickOnly, disabled });
  return (
    <button type="button" className={'kkey ' + className} aria-label={title} title={title} aria-pressed={pressed} {...press}>
      {label}
    </button>
  );
}

/**
 * One row of the keys a phone keyboard lacks. It scrolls sideways when it does not fit; the
 * keyboard toggle and the "more" key stay put at its ends. More keys open in a tray above the
 * row, over the terminal, so opening it does not resize the terminal.
 */
export function KeyBar({ onKey, ctrl, onCtrl, typing, onSelectText, onPaste, disabled, tmux }: KeyBarProps) {
  const [more, setMore] = useState(false);
  // tmux's scroll (copy) mode was entered from here and, as far as this bar knows, not left:
  // the same key then offers the way out. Typed keys are not seen here, so it is a reminder, not a fact.
  const [scrolling, setScrolling] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const sendKey = (key: KeyId) => {
    if (key === 'ctrl-c') setScrolling(false); // ^C leaves copy mode too
    onKey(key);
  };

  // the tray closes when the person touches anything else
  useEffect(() => {
    if (!more) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setMore(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [more]);

  return (
    <div className={'keybar' + (disabled ? ' keybar--disabled' : '')} role="toolbar" aria-label="Terminal keys" ref={root}>
      {typing && (
        <ActionKey
          className={'kkey--typing' + (typing.active ? ' kkey--on' : '')}
          label={ICONS.keyboard}
          title={typing.active ? 'Typing into the terminal: tap to stop' : 'Type straight into the terminal'}
          pressed={typing.active}
          onPress={typing.toggle}
          onClickOnly // it focuses the terminal, which raises the keyboard only inside a user gesture
        />
      )}
      <div className="keybar__scroll">
        {MAIN_KEYS.map((def) => {
          if (def === 'ctrl') return <CtrlKey key="ctrl" state={ctrl} onCtrl={onCtrl} disabled={disabled} />;
          // (on the click: a browser hands over the clipboard only inside a user gesture)
          if (def === 'paste') return onPaste && <ActionKey key="paste" className="" label="Paste" title="Paste from the clipboard" onPress={onPaste} onClickOnly disabled={disabled} />;
          return <Key key={def.id} def={def} onKey={sendKey} disabled={disabled} />;
        })}
      </div>
      <ActionKey className={'kkey--more' + (more ? ' kkey--on' : '')} label={ICONS.more} title={more ? 'Fewer keys' : 'More keys'} pressed={more} onPress={() => setMore((m) => !m)} />
      {more && (
        <div className={'keybar__tray' + (tmux ? ' keybar__tray--tmux' : '')} role="group" aria-label="More keys">
          {/* a prefix this bar cannot send (a function key) gets no keys rather than wrong ones */}
          {tmux && prefixBytes(tmux.prefix) !== null && (
            <>
              <span className="keybar__group" aria-hidden="true">
                tmux
              </span>
              <TmuxKey label={prefixLabel(tmux.prefix)} name={'tmux prefix (' + prefixLabel(tmux.prefix) + '): the next key is a tmux command'} onPress={() => tmux.onKey('prefix')} disabled={disabled} />
              {/* one key into scroll mode and out of it again: how to leave is on the key, not in a manual */}
              <TmuxKey
                label={scrolling ? 'q · leave' : 'scroll'}
                name={scrolling ? 'tmux: leave scroll mode (sends q)' : 'tmux: scroll back (copy mode): then drag, or PgUp and PgDn'}
                on={scrolling}
                onPress={() => {
                  tmux.onKey(scrolling ? 'leave-copy-mode' : 'copy-mode');
                  setScrolling(!scrolling);
                }}
                disabled={disabled}
              />
              {TMUX_KEYS.filter((key) => key.id !== 'detach' || tmux.detachable).map((key) => (
                <TmuxKey
                  key={key.id}
                  label={key.label}
                  name={key.name}
                  onPress={() => {
                    if (key.id === 'detach') setMore(false); // the terminal is about to end: the tray has no more to do
                    tmux.onKey(key.id);
                  }}
                  disabled={disabled}
                />
              ))}
              {/* always there, at one fixed height: a line that came and went would move the keys under the finger */}
              <span className={'keybar__hint' + (scrolling ? ' keybar__hint--on' : '')} role="status">
                {scrolling ? 'scroll mode: drag, or PgUp / PgDn · q leaves it' : 'scroll: back through what tmux has shown'}
              </span>
              <span className="keybar__rule" aria-hidden="true" />
            </>
          )}
          {MORE_KEYS.map((def) => (
            <Key key={def.id} def={def} onKey={onKey} disabled={disabled} />
          ))}
          <ActionKey
            className="kkey--wide"
            label="Select text"
            title="Show the terminal's text to select and copy"
            onPress={() => {
              setMore(false);
              onSelectText();
            }}
          />
        </div>
      )}
    </div>
  );
}
