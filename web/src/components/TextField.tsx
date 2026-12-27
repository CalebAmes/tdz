import { useId } from 'react';
import type { InputHTMLAttributes, Ref } from 'react';
import './TextField.css';

export type TextFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'prefix'> & {
  label: string;
  /** fixed text shown inside the field before the input, e.g. ">" or "~/" */
  prefix?: string;
  hint?: string;
  /** error text; also turns the field red */
  error?: string;
  /** the <input> itself */
  ref?: Ref<HTMLInputElement>;
};

export function TextField({ label, prefix, hint, error, className, id, ref, ...rest }: TextFieldProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <div className={['field', error ? 'field--error' : '', className ?? ''].filter(Boolean).join(' ')}>
      <label className="field__label" htmlFor={inputId}>
        {label}
      </label>
      <div className="field__box">
        {prefix && (
          <span className="field__prefix" aria-hidden="true">
            {prefix}
          </span>
        )}
        <input ref={ref} id={inputId} className="field__input" aria-invalid={error ? true : undefined} {...rest} />
      </div>
      {(error || hint) && <p className="field__hint">{error || hint}</p>}
    </div>
  );
}
