import type { ReactNode } from 'react';

/** A faint line in zen mode's list ("3 ended") that opens to the rows it stands for. `children`: the rows shown now, or null. */
export function ZenFold({ line, open, onToggle, children }: { line: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className="zfold">
      <button type="button" className="zfold__line" aria-expanded={open} onMouseDown={(e) => e.preventDefault()} onClick={onToggle}>
        <svg className="zfold__arrow" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.5 2.5L8 6l-3.5 3.5" />
        </svg>
        {line}
      </button>
      {children && <ul className="zlist__rows">{children}</ul>}
    </section>
  );
}
