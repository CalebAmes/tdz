import { useId } from 'react';
import type { ReactNode } from 'react';
import { Button } from './Button.tsx';
import './Choice.css';

export type ChoiceProps<T extends string> = {
  label: ReactNode;
  /** The line under the label. */
  hint?: ReactNode;
  choices: readonly { choice: T; label: ReactNode }[];
  /** null: not known (yet). None is pressed then, and none can be. */
  chosen: T | null;
  onChoose: (choice: T) => void;
  disabled?: boolean;
  /** Every label is a picture with its name under it: seven in a row, or four where that is too much. */
  tiles?: boolean;
};

/** A setting with a few fixed choices: what Toggle is for two. */
export function Choice<T extends string>({ label, hint, choices, chosen, onChoose, disabled = false, tiles = false }: ChoiceProps<T>) {
  const id = useId();
  return (
    <div className={'choice' + (tiles ? ' choice--tiles' : '')}>
      <div className="choice__text">
        <span className="choice__label" id={id + '-label'}>
          {label}
        </span>
        {hint !== undefined && (
          <span className="choice__hint" id={id + '-hint'}>
            {hint}
          </span>
        )}
      </div>
      <div className="choice__buttons" role="group" aria-labelledby={id + '-label'} aria-describedby={hint === undefined ? undefined : id + '-hint'}>
        {choices.map((c) => (
          <Button key={c.choice} size="sm" pressed={chosen === c.choice} disabled={disabled || chosen === null} onClick={() => onChoose(c.choice)}>
            {c.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
