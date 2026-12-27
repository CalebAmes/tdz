import { useEffect, useRef, useState } from 'react';
import './InlineRename.css';

export type InlineRenameProps = {
  value: string;
  /** Called with the trimmed new name when it really changed. */
  onRename: (name: string) => void;
  /** Controlled editing state, so another control (a menu item) can start a rename. */
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
};

/** A name that turns into a text box when clicked. Enter or leaving the box saves, Esc cancels. */
export function InlineRename({ value, onRename, editing, onEditingChange }: InlineRenameProps) {
  const [draft, setDraft] = useState(value);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) return;
    setDraft(value);
    input.current?.focus();
    input.current?.select();
    // Only when editing starts: `value` is left out of the dependencies on purpose, so a name
    // pushed by the server does not overwrite what is being typed.
  }, [editing]);

  function commit() {
    const name = draft.trim();
    onEditingChange(false);
    if (name && name !== value) onRename(name);
  }

  if (!editing) {
    return (
      <button type="button" className="rename rename--idle" onClick={() => onEditingChange(true)} title="Rename" aria-label={'Rename ' + value}>
        <span className="rename__text">{value}</span>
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
