// The folder box of the new-session dialog: a text field that completes folder names the way
// Tab does in a shell, and says plainly whether what has been typed is a real folder.
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { DirListing } from '../../../../shared/api.ts';
import { listDirs } from '../../api.ts';
import { TextField } from '../TextField.tsx';

const DEBOUNCE_MS = 150;
/** More matches than this are not worth showing as buttons; typing another letter narrows them. */
const MAX_SUGGESTIONS = 40;

export type LocationCheck = 'checking' | 'exists' | 'missing' | 'unknown';

export type LocationFieldProps = {
  value: string;
  onChange: (value: string) => void;
  /** Reports whether the typed path is an existing folder, for the launch button. */
  onCheck: (check: LocationCheck) => void;
  /** Put the cursor in the box when the dialog opens (a dialog that is only about the folder). */
  autoFocus?: boolean;
  /** What the box is for, when it is not the session's own folder ("Project folder"). */
  label?: string;
  /** The box may stay empty: what that means, shown instead of the request to type a folder. */
  emptyHint?: string;
};

type Lookup = { for: string; listing: DirListing | null; failed: boolean };

export function LocationField({ value, onChange, onCheck, autoFocus = false, label = 'Folder', emptyHint }: LocationFieldProps) {
  // (a sheet may hold two of these: the session's folder and an agent's project)
  const listId = useId();
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);

  // Ask the server about the typed path, a moment after the last keystroke.
  useEffect(() => {
    const aborter = new AbortController();
    const timer = window.setTimeout(() => {
      listDirs(value, aborter.signal)
        .then((listing) => setLookup({ for: value, listing, failed: false }))
        .catch(() => {
          if (!aborter.signal.aborted) setLookup({ for: value, listing: null, failed: true });
        });
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      aborter.abort();
    };
  }, [value]);

  const current = lookup !== null && lookup.for === value ? lookup : null;
  const listing = current?.listing ?? null;
  // While a newer answer is on its way, keep showing the previous suggestions so the list does not flicker.
  const entries = (listing ?? lookup?.listing)?.entries.slice(0, MAX_SUGGESTIONS) ?? [];
  const hidden = ((listing ?? lookup?.listing)?.entries.length ?? 0) - entries.length;

  const check: LocationCheck = current === null ? 'checking' : current.failed ? 'unknown' : listing?.exists ? 'exists' : 'missing';
  useEffect(() => onCheck(check), [check, onCheck]);
  useEffect(() => setActive(-1), [value]);

  function accept(index: number) {
    const entry = entries[index];
    if (!entry) return;
    // the trailing slash lists the folder's own sub-folders next
    onChange(entry.display.endsWith('/') ? entry.display : entry.display + '/');
    input.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (entries.length === 0) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => (i === -1 && step === -1 ? entries.length - 1 : (i + step + entries.length) % entries.length));
    } else if (event.key === 'Tab' && !event.shiftKey && entries.length > 0 && check !== 'checking') {
      event.preventDefault();
      accept(active === -1 ? 0 : active);
    } else if (event.key === 'Enter' && active !== -1) {
      event.preventDefault(); // pick the highlighted folder instead of launching
      accept(active);
    } else if (event.key === 'Escape' && active !== -1) {
      event.preventDefault(); // first Esc only drops the highlight; the dialog stays open
      setActive(-1);
    }
  }

  let hint: string | undefined;
  let error: string | undefined;
  if (value.trim() === '') hint = emptyHint ?? 'Type a folder, e.g. ~/code/project';
  else if (check === 'checking') hint = 'checking…';
  else if (check === 'unknown') hint = 'Cannot check this folder right now (the server is not answering).';
  else if (check === 'exists') hint = '✓ folder exists';
  else if (!/^[~/]/.test(value.trim())) error = 'Start with ~/ or /';
  else if (entries.length > 0) hint = 'Not a folder yet: keep typing or pick a match below.';
  else error = 'No such folder';

  return (
    // (an empty box is not "an existing folder", whatever the server says about the home folder it would list)
    <div className={'locfield locfield--' + (value.trim() === '' ? 'empty' : check)}>
      <TextField
        ref={input}
        label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        hint={hint}
        error={error}
        placeholder="~/code/project"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        role="combobox"
        aria-expanded={entries.length > 0}
        aria-controls={listId}
        aria-activedescendant={active === -1 ? undefined : listId + '-' + active}
        data-autofocus={autoFocus || undefined}
      />
      {entries.length > 0 && (
        <ul className="locfield__list" id={listId} role="listbox" aria-label="Matching folders">
          {entries.map((entry, i) => (
            <li key={entry.path} role="presentation">
              <button
                type="button"
                id={listId + '-' + i}
                role="option"
                aria-selected={i === active}
                tabIndex={-1}
                className={'locfield__option mono' + (i === active ? ' is-active' : '')}
                onClick={() => accept(i)}
              >
                {entry.name}/
              </button>
            </li>
          ))}
          {hidden > 0 && <li className="locfield__more mono">+{hidden} more — keep typing</li>}
        </ul>
      )}
    </div>
  );
}
