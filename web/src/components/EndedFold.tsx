import type { ReactNode } from 'react';
import type { Session } from '../../../shared/api.ts';
import { endedLine } from '../lib/sessionState.ts';
import './EndedFold.css';

/** The ended sessions as one quiet line ("3 ended, 1 failed") that opens to them. `children`: what is shown of them now. Zen mode has a line of its own (ZenFold.tsx). */
export function EndedFold({ ended, open, onToggle, children }: { ended: readonly Session[]; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className="efold" aria-label="Ended sessions">
      <button type="button" className="efold__line" aria-expanded={open} onClick={onToggle}>
        <svg className="efold__arrow" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" aria-hidden="true">
          <path d="M4.5 2.5L8 6l-3.5 3.5" />
        </svg>
        {endedLine(ended)}
      </button>
      {children}
    </section>
  );
}
