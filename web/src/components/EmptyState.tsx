import type { ReactNode } from 'react';
import { Sprite } from './Sprite.tsx';
import type { SpriteName, SpriteState } from './Sprite.tsx';
import './EmptyState.css';

export type EmptyStateProps = {
  /** a few words, set as a stencil title: "Nothing running" */
  title: string;
  /** the same in Japanese, as a small red label */
  jp?: string;
  /** who keeps the empty place company; the house cat when not given */
  character?: SpriteName;
  state?: SpriteState;
  /** what to do about it (a button or two) */
  action?: ReactNode;
  /** 'slim' for narrow panes and lists: a smaller character, less air */
  size?: 'full' | 'slim';
  className?: string;
  /** a sentence on why it is empty or what would fill it */
  children?: ReactNode;
};

/**
 * The "nothing here" moment of a list or a page: a character on a small screentone stage, a
 * stencil title and one line, instead of a blank box. Calm mode keeps it still.
 */
export function EmptyState({ title, jp, character, state = 'idle', action, size = 'full', className, children }: EmptyStateProps) {
  return (
    <div className={['empty', 'empty--' + size, className ?? ''].filter(Boolean).join(' ')}>
      <div className="empty__stage" aria-hidden="true">
        <Sprite character={character} state={state} scale={size === 'slim' ? 2 : 3} />
      </div>
      <div className="empty__words">
        <p className="empty__title">
          {title}
          {jp && <span className="empty__jp jp">{jp}</span>}
        </p>
        {children && <p className="empty__line">{children}</p>}
        {action && <div className="empty__action">{action}</div>}
      </div>
    </div>
  );
}
