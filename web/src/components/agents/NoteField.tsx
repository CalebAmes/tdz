import { useEffect, useRef, useState } from 'react';
import './AgentHeader.css';

/** The agent's note, edited in place: a click turns the line into a text box; Enter or leaving the box saves, Esc cancels. */
export function NoteField({ value, onSave }: { value: string; /** called with the trimmed text when it changed ("" clears the note) */ onSave: (note: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) return;
    setDraft(value);
    input.current?.focus();
    // Only when editing starts: a note pushed by a reload must not overwrite what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  function commit() {
    const note = draft.trim();
    setEditing(false);
    if (note !== value) onSave(note);
  }

  if (!editing) {
    return (
      <button type="button" className={'anote' + (value ? '' : ' anote--empty')} onClick={() => setEditing(true)} title="Edit the note" aria-label={value ? 'Note: ' + value + '. Edit' : 'Add a note'}>
        {value || '+ add a note — what this agent is for'}
      </button>
    );
  }
  return (
    <input
      ref={input}
      className="anote anote--editing"
      value={draft}
      maxLength={200}
      aria-label="Note"
      placeholder="what this agent is for"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        else if (e.key === 'Escape') setEditing(false);
      }}
    />
  );
}
