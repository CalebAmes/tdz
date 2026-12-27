import type { ReactNode } from 'react';
import './Panel.css';

/** The palette a panel (or any subtree, through the accent-* classes) can be keyed to. */
export type Accent = 'red' | 'pink' | 'amber' | 'steel' | 'jade' | 'bone';

export type PanelProps = {
  title?: ReactNode;
  /** small Japanese sub-label next to the title */
  jp?: string;
  accent?: Accent;
  /** right side of the title bar */
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
};

/** A flat printed panel: a hairline box with a coloured tab on its top edge and a label bar. */
export function Panel({ title, jp, accent = 'red', actions, className, children }: PanelProps) {
  return (
    <section className={['panel', 'accent-' + accent, className ?? ''].filter(Boolean).join(' ')}>
      {(title || actions) && (
        <header className="panel__head">
          {title && <h3 className="panel__title">{title}</h3>}
          {jp && <span className="panel__jp jp">{jp}</span>}
          {actions && <div className="panel__actions">{actions}</div>}
        </header>
      )}
      <div className="panel__body">{children}</div>
    </section>
  );
}
