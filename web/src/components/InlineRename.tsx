import { useEffect, useRef, useState } from 'react';
import './InlineRename.css';

export type InlineRenameProps = {
  value: string;
  /** The small line under it, if it has one. */
  byline?: string | null;
  /** The person typed this name: emptying the box takes it away again. */
  typed?: boolean;
  /** Called with the trimmed new name when it really changed; with "" when a typed name is to go. */
  onRename: (name: string) => void;
  /** Controlled editing state, so another control (a menu item) can start a rename. */
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
};

/** A name that turns into a text box when clicked. Enter or leaving the box saves, Esc cancels. */
export function InlineRename({ value, byline = null, typed = false, onRename, editing, onEditingChange }: InlineRenameProps) {
  const [draft, setDraft] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  /** What the box began with: a title may change while it is open, and an untouched box must not make a typed name of the old one. */
  const before = useRef(value);

  useEffect(() => {
    if (!editing) return;
    setDraft(value);
    before.current = value;
    input.current?.focus();
    input.current?.select();
    // Only when editing starts: `value` is left out of the dependencies on purpose, so a name
    // pushed by the server does not overwrite what is being typed.
  }, [editing]);

  function commit() {
    const name = draft.trim();
    onEditingChange(false);
    if (name === before.current || (name === '' && !typed)) return;
    onRename(name);
  }

  if (!editing) {
    return (
      <button type="button" className="rename rename--idle" onClick={() => onEditingChange(true)} title={'Rename ' + value} aria-label={'Rename ' + value + (byline === null ? '' : ' (' + byline + ')')}>
        <span className="rename__text">{value}</span>
        {byline !== null && <span className="rename__byline">{byline}</span>}
      </button>
    );
  }
  return (
    <input
      ref={input}
      className="rename rename--editing"
      value={draft}
      maxLength={80}
      aria-label="Session name"
      placeholder={typed ? 'empty: named by itself again' : undefined}
      autoComplete="off"
      autoCapitalize="off"
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        else if (e.key === 'Escape') onEditingChange(false);
      }}
    />
  );
}
