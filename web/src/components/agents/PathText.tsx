import { useState } from 'react';
import { useMediaQuery } from '../../hooks/useMediaQuery.ts';
import { truncateMiddle } from '../../lib/agents.ts';
import './PathText.css';

/** How many characters of a path fit on one line of a card, by window width (monospace at the micro size). */
function usePathBudget(): number {
  const tiny = useMediaQuery('(max-width: 359px)');
  const phone = useMediaQuery('(max-width: 479px)');
  const tablet = useMediaQuery('(max-width: 899px)');
  return tiny ? 26 : phone ? 34 : tablet ? 56 : 72;
}

/**
 * A folder or file path on one line. When it is too long it is cut in the middle (both ends
 * matter) and becomes a button: a tap shows the whole path, wrapped; another tap folds it again.
 */
export function PathText({ path, max, className }: { path: string; /** characters; by default what fits the window */ max?: number; className?: string }) {
  const budget = usePathBudget();
  const [open, setOpen] = useState(false);
  const short = truncateMiddle(path, max ?? budget);
  const cls = ['pathtext', 'mono', className ?? ''].filter(Boolean).join(' ');
  if (short === path) return <span className={cls}>{path}</span>;
  return (
    <button type="button" className={cls + ' pathtext--cut' + (open ? ' is-open' : '')} aria-expanded={open} aria-label={path} title={path} onClick={() => setOpen(!open)}>
      {open ? path : short}
    </button>
  );
}
