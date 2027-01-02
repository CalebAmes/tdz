import './FoldHead.css';

export type FoldHeadProps = { title: string; jp: string; count: number; /** A few words beside the count ("1 failed"). */ note?: string | null; open: boolean; onToggle: () => void };

/** The heading of a part of the session lists that folds away to this one line: the tmux sessions, the ended ones. */
export function FoldHead({ title, jp, count, note, open, onToggle }: FoldHeadProps) {
  return (
    <h2 className="fhead">
      <button type="button" className="section-title fhead__title" aria-expanded={open} onClick={onToggle}>
        <span>{title}</span>
        <span className="jp">{jp}</span>
        <span className="fhead__end">
          {note && <span className="fhead__note">{note}</span>}
          <span className="tag tag--dim fhead__count">{count}</span>
        </span>
        <svg className="fhead__arrow" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="square" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
    </h2>
  );
}
