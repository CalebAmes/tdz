import { useId } from 'react';
import type { ReactNode, Ref } from 'react';
import './Fold.css';

export type FoldProps = {
  open: boolean;
  onToggle: () => void;
  /** The one line that is always there: what this is, and what is chosen inside it. */
  summary: ReactNode;
  /** A short word at the row's right end, before the arrow ("optional", the chosen value). */
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  /** The fold's own box (to bring it into view). */
  ref?: Ref<HTMLDivElement>;
};

/**
 * One quiet row that opens to show more: options most starts do not need, kept a tap away so
 * a sheet stays short on a phone. The row is the whole touch target.
 */
export function Fold({ open, onToggle, summary, aside, children, className, ref }: FoldProps) {
  const id = useId();
  return (
    <div ref={ref} className={'fold' + (open ? ' is-open' : '') + (className ? ' ' + className : '')}>
      <button type="button" className="fold__row" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        <span className="fold__text">
          <span className="fold__summary">{summary}</span>
          {aside && <span className="fold__aside">{aside}</span>}
        </span>
        <svg className="fold__arrow" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="square" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div className="fold__body" id={id}>
          {children}
        </div>
      )}
    </div>
  );
}
