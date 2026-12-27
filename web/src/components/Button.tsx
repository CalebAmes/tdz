import type { ButtonHTMLAttributes, ReactNode } from 'react';
import './Button.css';

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'danger';
  size?: 'md' | 'sm';
  /** show the pressed look (for toggles; also sets aria-pressed) */
  pressed?: boolean;
  /** The action it started is still under way: it cannot be pressed again, and says so with moving stripes instead of a spinner. */
  busy?: boolean;
  children: ReactNode;
};

export function Button({ variant = 'ghost', size = 'md', pressed, busy = false, disabled, className, children, type = 'button', ...rest }: ButtonProps) {
  const cls = ['btn', 'btn--' + variant, 'btn--' + size, pressed ? 'is-pressed' : '', busy ? 'is-busy' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <button type={type} className={cls} aria-pressed={pressed} aria-busy={busy || undefined} disabled={disabled || busy} {...rest}>
      <span className="btn__label">{children}</span>
    </button>
  );
}
