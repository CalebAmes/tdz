import type { ReactNode } from 'react';

/** A faint line in zen mode's list ("3 ended") that opens to the rows it stands for. `current`: the session on screen is one of them. */
export function ZenFold({ word, count, open, current = false, onToggle, children }: { word: string; count: number; open: boolean; current?: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className="zfold">
      <button type="button" className={'zfold__line' + (current && !open ? ' is-selected' : '')} aria-expanded={open} onMouseDown={(e) => e.preventDefault()} onClick={onToggle}>
        <svg className="zfold__arrow" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.5 2.5L8 6l-3.5 3.5" />
        </svg>
        {count} {word}
      </button>
      {open && <ul className="zlist__rows">{children}</ul>}
    </section>
  );
}
