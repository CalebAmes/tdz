import type { ReactNode } from 'react';
import type { Session } from '../../../shared/api.ts';
import { failedCount } from '../lib/sessionState.ts';
import { FoldHead } from './FoldHead.tsx';
import './EndedFold.css';

/** The ended sessions, folded to a heading like the tmux sessions'. `children`: what is shown of them now. Zen mode has a line of its own (ZenFold.tsx). */
export function EndedFold({ ended, open, onToggle, children }: { ended: readonly Session[]; open: boolean; onToggle: () => void; children: ReactNode }) {
  const failed = failedCount(ended);
  return (
    <section className="efold" aria-label="Ended sessions">
      <FoldHead title="Ended" jp="終了" count={ended.length} note={failed > 0 ? failed + ' failed' : null} open={open} onToggle={onToggle} />
      {children}
    </section>
  );
}
