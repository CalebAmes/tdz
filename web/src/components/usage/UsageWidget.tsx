import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FocusEvent } from 'react';
import type { Usage } from '../../../../shared/api.ts';
import { useNow } from '../../hooks/useNow.ts';
import { summaryOf } from '../../lib/usage.ts';
import { useUsage } from '../../stores/usage.ts';
import { LimitDefaults, USAGE_TICK_MS, UsageDetails, UsageFoot, UsageHead, useUsageReader } from './UsageDetails.tsx';
import { UsageBar, UsageMark } from './UsageFigure.tsx';

function Panel({ id, usage, onClose }: { id: string; usage: Usage; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const reader = useUsageReader();
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="upanel" id={id} role="dialog" aria-label="Usage" tabIndex={-1} ref={ref}>
      <UsageHead onClose={onClose} />
      <div className="upanel__body">
        <UsageDetails usage={usage} onLeave={onClose} />
      </div>
      <LimitDefaults usage={usage} />
      <footer className="upanel__foot">
        <UsageFoot usage={usage} reader={reader} onLeave={onClose} />
      </footer>
    </div>
  );
}

/**
 * How much of their limits the accounts have used, at the foot of the sidebar: a row each, or in the
 * rail a mark and a number. A press opens all of it in a panel over the page, which moves nothing
 * and gives the focus back to whatever had it (the terminal, mostly).
 */
export function UsageWidget() {
  const usage = useUsage();
  const now = useNow(USAGE_TICK_MS);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const cameFrom = useRef<HTMLElement | null>(null);
  const id = useId();

  const close = useCallback(() => {
    setOpen(false);
    cameFrom.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false); // (the press decides where the focus goes)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation(); // not for what is under it
      close();
    }
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, close]);

  if (!usage || usage.accounts.length === 0) return null;
  const summaries = usage.accounts.map((account) => summaryOf(account, now));

  function toggle() {
    if (open) return close();
    cameFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
  }
  function onBlur(event: FocusEvent) {
    // moved on with the keyboard; a window that is merely left has no relatedTarget
    if (event.relatedTarget && !root.current?.contains(event.relatedTarget)) setOpen(false);
  }

  return (
    <div className="usage" ref={root} onBlur={onBlur}>
      <button
        type="button"
        className="usage__rows"
        onMouseDown={(e) => e.preventDefault() /* what has the focus gets it back */}
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={'Usage' + (usage.fake ? ' (made up)' : '') + ': ' + summaries.map((s) => s.words).join('; ')}
      >
        {usage.fake && <span className="usage__madeup">Made up</span>}
        {summaries.map((s) => (
          <span key={s.id} className={'urow mono' + (s.stale ? ' is-stale' : '')}>
            <UsageMark of={s} />
            <span className="urow__name">{s.name}</span>
            <span className="urow__note">{s.note}</span>
            <span className={'urow__percent unum unum--' + s.tone}>{s.figure}</span>
            <UsageBar percent={s.percent} tone={s.tone} />
          </span>
        ))}
        {/* the rail has no room for names */}
        {!open && (
          <span className="usage__tip" aria-hidden="true">
            {summaries.map((s) => (
              <span key={s.id}>{s.words}</span>
            ))}
          </span>
        )}
      </button>
      {open && <Panel id={id} usage={usage} onClose={close} />}
    </div>
  );
}
