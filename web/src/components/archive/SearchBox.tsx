import type { KeyboardEvent, Ref } from 'react';
import './SearchBox.css';

export type SearchBoxProps = {
  value: string;
  onChange: (value: string) => void;
  /** What is searched, for the placeholder and screen readers: "every knowledge base", "agents". */
  scope: string;
  /** Arrow keys and Enter are the caller's (they walk and open the results). */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** A short word at the right end: "searching…", "12 hits". */
  status?: string;
  size?: 'lg' | 'md';
  autoFocus?: boolean;
  ref?: Ref<HTMLInputElement>;
};

/** The search field: a magnifier, the text, a status word and a button to clear it. */
export function SearchBox({ value, onChange, scope, onKeyDown, status, size = 'md', autoFocus, ref }: SearchBoxProps) {
  return (
    <div className={'kbsearch kbsearch--' + size} role="search">
      <svg className="kbsearch__icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
        <path d="M10.5 4a6.5 6.5 0 110 13 6.5 6.5 0 010-13zM15.5 15.5L20 20" />
      </svg>
      <input
        ref={ref}
        className="kbsearch__input"
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(event) => {
          // Esc empties the box first; only an empty box lets it through to whatever is around
          if (event.key === 'Escape' && value !== '') {
            event.preventDefault();
            onChange('');
            return;
          }
          onKeyDown?.(event);
        }}
        placeholder={'Search ' + scope}
        aria-label={'Search ' + scope}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
        autoFocus={autoFocus}
      />
      {status && (
        <span className="kbsearch__status mono" aria-live="polite">
          {status}
        </span>
      )}
      {value !== '' && (
        <button type="button" className="kbsearch__clear" onClick={() => onChange('')} aria-label="Clear the search">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      )}
    </div>
  );
}
