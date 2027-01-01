// Short messages that slide in at the edge of the screen and leave by themselves.
// Used for things that happen away from where you are looking: something went wrong (a stop that
// the server refused), or a session wants you while you are on another page (components/signals).
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { useFx } from '../hooks/useFx.tsx';
import { useLingering } from '../hooks/useLingering.ts';
import { useWords } from '../hooks/useTheme.ts';
import { useZen } from '../hooks/useZen.ts';
import { zenToast } from '../lib/zen.ts';
import { StatusLight } from './StatusLight.tsx';
import type { LightState } from './StatusLight.tsx';
import './Toaster.css';

export type ToastTone = 'error' | 'info' | 'needs' | 'turn';

export type ToastInput = {
  text: string;
  tone?: ToastTone;
  /** A state light in place of the ERROR / INFO word: the same shape the session's card shows. */
  light?: LightState;
  /** One thing to do about it ("GO"): a tap on the slip does it, and takes the slip away. */
  action?: { label: string; onSelect: () => void };
  /** How long it stays (default 6 s). */
  ms?: number;
  /** A name to take it away by before its time (see `dismiss`); a new slip with the same name replaces the old one. */
  key?: string;
};
type Toast = ToastInput & { id: number; tone: ToastTone; ms: number };

const SHOW_MS = 6000;
const MAX_SHOWN = 3;
/** A dismissed slip takes this long to leave (toast-out in Toaster.css). */
const LEAVE_MS = 160;
/** A finger that has moved this far sideways is swiping, not tapping (px)… */
const SWIPE_START = 10;
/** …and letting go this far out takes the slip away. */
const SWIPE_AWAY = 72;

type Notify = (text: string, tone?: ToastTone) => void;
export type Toaster = {
  notify: Notify;
  show: (toast: ToastInput) => void;
  /** Takes away the slip shown under this key, if it is still there. */
  dismiss: (key: string) => void;
  /** New words for the slip shown under this key, if it is still there (its time keeps running). */
  reword: (key: string, text: string) => void;
};
const ToastContext = createContext<Toaster | null>(null);

const idOf = (t: Toast) => String(t.id);

/**
 * One slip. A tap on it does its action (or, without one, takes it away); the ✕ at its end
 * always takes it away, and so does pushing it off to either side with a finger.
 */
function Slip({ toast: t, leaving, onClose }: { toast: Toast; leaving: boolean; onClose: () => void }) {
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  /** The slip was dragged: the click that ends the gesture is not a tap. */
  const swallowClick = useRef(false);

  const slide = (el: HTMLElement, dx: number) => {
    el.style.transform = dx === 0 ? '' : 'translateX(' + dx + 'px)';
    el.style.opacity = dx === 0 ? '' : String(Math.max(0.2, 1 - Math.abs(dx) / 240));
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    drag.current = { x: event.clientX, y: event.clientY, moved: false };
    swallowClick.current = false;
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    // a mouse let go somewhere else: that press is over
    if (event.pointerType === 'mouse' && event.buttons === 0) {
      drag.current = null;
      return;
    }
    const dx = event.clientX - start.x;
    if (!start.moved && (Math.abs(dx) < SWIPE_START || Math.abs(dx) < Math.abs(event.clientY - start.y))) return;
    if (!start.moved) {
      start.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    slide(event.currentTarget, dx);
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    drag.current = null;
    if (!start?.moved) return;
    swallowClick.current = true;
    if (event.type === 'pointerup' && Math.abs(event.clientX - start.x) >= SWIPE_AWAY) onClose();
    else slide(event.currentTarget, 0);
  };

  const words = useWords();
  const act = () => {
    onClose();
    t.action?.onSelect();
  };
  return (
    <div
      className={'toast toast--' + t.tone + (leaving ? ' toast--leaving' : '')}
      style={{ '--fuse': t.ms + 'ms' } as CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClickCapture={(event) => {
        if (!swallowClick.current) return;
        swallowClick.current = false;
        event.stopPropagation();
      }}
    >
      <button type="button" className="toast__body" onClick={act} title={t.action ? undefined : 'Dismiss'} tabIndex={leaving ? -1 : undefined}>
        {t.light ? <StatusLight state={t.light} className="toast__light" /> : <span className="toast__tag">{words(t.tone === 'error' ? 'ERROR' : 'INFO')}</span>}
        <span className="toast__text">{t.text}</span>
        {t.action && <span className="toast__action">{t.action.label}</span>}
      </button>
      <button type="button" className="toast__close" onClick={onClose} aria-label="Dismiss" title="Dismiss" tabIndex={leaving ? -1 : undefined}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const { calm } = useFx();

  const remove = useCallback((id: number) => setToasts((prev) => prev.filter((t) => t.id !== id)), []);
  const show = useCallback(
    (input: ToastInput) => {
      const toast: Toast = { ...input, id: nextId.current++, tone: input.tone ?? 'error', ms: input.ms ?? SHOW_MS };
      setToasts((prev) => [...prev.filter((t) => toast.key === undefined || t.key !== toast.key).slice(-(MAX_SHOWN - 1)), toast]);
      window.setTimeout(() => remove(toast.id), toast.ms);
    },
    [remove],
  );
  const toaster = useMemo<Toaster>(
    () => ({
      show,
      notify: (text, tone) => show({ text, tone }),
      dismiss: (key) => setToasts((prev) => (prev.some((t) => t.key === key) ? prev.filter((t) => t.key !== key) : prev)),
      reword: (key, text) => setToasts((prev) => (prev.some((t) => t.key === key && t.text !== text) ? prev.map((t) => (t.key === key ? { ...t, text } : t)) : prev)),
    }),
    [show],
  );

  const zen = useZen();
  const shown = useLingering(zen ? toasts.filter(zenToast) : toasts, idOf, LEAVE_MS, !calm);

  return (
    <ToastContext.Provider value={toaster}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {shown.map(({ key, item, leaving }) => (
          <Slip key={key} toast={item} leaving={leaving} onClose={() => remove(item.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** The whole toaster: slips with a light, an action, a time of their own, and taking one away early. */
export function useToaster(): Toaster {
  const toaster = useContext(ToastContext);
  if (!toaster) throw new Error('useToaster must be used inside <ToastProvider>');
  return toaster;
}

/** The plain form: a line of text, an error unless said otherwise. */
export function useToast(): Notify {
  return useToaster().notify;
}
