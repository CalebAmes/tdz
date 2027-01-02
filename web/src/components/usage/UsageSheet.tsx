import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useWords } from '../../hooks/useTheme.ts';
import { useNow } from '../../hooks/useNow.ts';
import { summaryLine, summaryOf } from '../../lib/usage.ts';
import type { UsageSummary } from '../../lib/usage.ts';
import { useUsage } from '../../stores/usage.ts';
import { LimitDefaults, USAGE_TICK_MS, UsageDetails, UsageFoot, UsageHead, useUsageReader } from './UsageDetails.tsx';
import { UsageFigure } from './UsageFigure.tsx';

/** How long it takes to leave; keep in step with usheet-out in Usage.css. */
const CLOSE_MS = 140;
/** A finger that only taps moves this much. */
const SLOP_PX = 4;
/** Pulled down this far, or this fast (px per ms), it goes. */
const PULL_PX = 90;
const FLICK = 0.5;

/** The numbers for a phone's line, empty when there is nothing to show; `all`: of every account, also those the line has no room for. */
export function useUsageLine(): { line: UsageSummary[]; all: UsageSummary[]; fake: boolean } {
  const usage = useUsage();
  const now = useNow(USAGE_TICK_MS);
  const accounts = usage?.accounts ?? [];
  return { line: summaryLine(accounts, now), all: accounts.map((account) => summaryOf(account, now)), fake: usage?.fake === true };
}

/** The line as it is drawn, on the strip and in a session's menu. */
export function UsageLine({ line, fake }: { line: readonly UsageSummary[]; fake: boolean }) {
  const words = useWords();
  return (
    <>
      {fake && <span className="usim">{words('SIM')}</span>}
      {line.map((s) => (
        <UsageFigure key={s.id} summary={s} />
      ))}
    </>
  );
}

/** Pulling the sheet down with a finger, from anywhere on it that is not scrolled. */
function usePullDown(sheet: RefObject<HTMLElement | null>, body: RefObject<HTMLElement | null>, onGone: () => void) {
  const gone = useRef(onGone);
  gone.current = onGone;
  useEffect(() => {
    const el = sheet.current;
    if (!el) return;
    let from: { x: number; y: number; at: number } | null = null;
    let pulled: number | null = null; // null: not yet known to be a pull
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]!;
      const scrolled = body.current?.contains(event.target as Node) === true && body.current.scrollTop > 0;
      from = event.touches.length === 1 && !scrolled ? { x: touch.clientX, y: touch.clientY, at: event.timeStamp } : null;
      pulled = null;
    };
    const onMove = (event: TouchEvent) => {
      if (!from) return;
      const touch = event.touches[0]!;
      const down = touch.clientY - from.y;
      if (pulled === null && Math.max(Math.abs(down), Math.abs(touch.clientX - from.x)) < SLOP_PX) return;
      if (pulled === null && (down <= 0 || Math.abs(touch.clientX - from.x) > down)) {
        from = null; // up or sideways: a scroll, which is the browser's
        return;
      }
      event.preventDefault();
      pulled = Math.max(0, down);
      el.style.transform = `translateY(${pulled}px)`;
    };
    const onEnd = (event: TouchEvent) => {
      if (from && pulled !== null) {
        if (event.type === 'touchend' && (pulled > PULL_PX || pulled / (event.timeStamp - from.at) > FLICK)) gone.current();
        else el.style.transform = '';
      }
      from = null;
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, [sheet, body]);
}

/**
 * All of the usage on a phone: a sheet from the bottom edge, over the page or a session. It ends with the
 * button, a pull down, a tap beside it or Esc. A <dialog>, so what is under it is left as it was,
 * and whatever had the focus gets it back.
 */
export function UsageSheet({ onClose }: { onClose: () => void }) {
  const usage = useUsage();
  const reader = useUsageReader();
  const dialog = useRef<HTMLDialogElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);

  // (a layout effect: closed while it is still in the page, a dialog gives the focus back)
  useLayoutEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    sheet.current?.focus(); // not its first button: that would look pressed
    return () => el?.close();
  }, []);

  function dismiss() {
    if (document.documentElement.dataset['fx'] === 'full') setClosing(true);
    else onClose();
  }
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(onClose, CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [closing, onClose]);
  usePullDown(sheet, body, dismiss);

  return (
    <dialog
      ref={dialog}
      className={'usheet' + (closing ? ' is-closing' : '')}
      aria-label="Usage"
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) dismiss(); // beside the sheet: the dialog itself fills the screen
      }}
    >
      <div className="usheet__sheet" ref={sheet} tabIndex={-1}>
        <UsageHead onClose={dismiss} />
        <div className="upanel__body" ref={body}>
          {usage && <UsageDetails usage={usage} onLeave={onClose} />}
        </div>
        {usage && <LimitDefaults usage={usage} />}
        <footer className="upanel__foot">{usage && <UsageFoot usage={usage} reader={reader} onLeave={onClose} />}</footer>
      </div>
    </dialog>
  );
}

/** The phone's top strip: a mark and a percent per account or CLI, always there; a tap opens the sheet. */
export function UsageStrip() {
  const { line, fake } = useUsageLine();
  const [open, setOpen] = useState(false);
  if (line.length === 0) return null;
  return (
    <>
      <button type="button" className="ustrip" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={'Usage' + (fake ? ' (made up)' : '') + ': ' + line.map((s) => s.words).join('; ')}>
        <UsageLine line={line} fake={fake} />
      </button>
      {open && <UsageSheet onClose={() => setOpen(false)} />}
    </>
  );
}
