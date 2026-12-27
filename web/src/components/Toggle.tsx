import { useId } from 'react';
import type { ReactNode } from 'react';
import './Toggle.css';

export type ToggleProps = {
  /** null: not known (yet). The switch then shows no position and cannot be used — it must not claim "off". */
  checked: boolean | null;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  /** second line under the label */
  hint?: ReactNode;
  disabled?: boolean;
};

/**
 * An on/off switch with its label; the whole row is the touch target.
 * For assistive technology the switch is named by the label alone and described by the hint.
 */
export function Toggle({ checked, onChange, label, hint, disabled }: ToggleProps) {
  const id = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked === true}
      aria-busy={checked === null || undefined}
      aria-labelledby={id + '-label'}
      aria-describedby={hint ? id + '-hint' : undefined}
      disabled={disabled || checked === null}
      className={'toggle' + (checked === null ? ' toggle--unknown' : '')}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle__track" aria-hidden="true">
        <span className="toggle__thumb" />
      </span>
      <span className="toggle__text">
        <span className="toggle__label" id={id + '-label'}>
          {label}
        </span>
        {hint && (
          <span className="toggle__hint" id={id + '-hint'}>
            {hint}
          </span>
        )}
      </span>
      <span className="toggle__state" aria-hidden="true">
        {checked === null ? '—' : checked ? 'ON' : 'OFF'}
      </span>
    </button>
  );
}
