import { useCallback, useId, useState } from 'react';
import type { FormEvent } from 'react';
import type { KbSource } from '../../../../shared/api.ts';
import { addKbSource, errorText } from '../../api.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { TextField } from '../TextField.tsx';
import { LocationField } from '../new-session/LocationField.tsx';
import type { LocationCheck } from '../new-session/LocationField.tsx';

/** Registers a folder on its own as a knowledge base. The folder must exist; nothing in it is touched. */
export function AddFolderDialog({ onAdded, onClose }: { onAdded: (source: KbSource) => void; onClose: () => void }) {
  const formId = useId();
  const [path, setPath] = useState('~/');
  const [check, setCheck] = useState<LocationCheck>('checking');
  const [label, setLabel] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onCheck = useCallback((c: LocationCheck) => setCheck(c), []);

  // "unknown" (the check itself failed) does not block: the server has the last word anyway
  const ready = check === 'exists' || check === 'unknown';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || adding) return;
    setAdding(true);
    setError(null);
    try {
      onAdded(await addKbSource(path.trim(), label.trim() || undefined));
    } catch (err) {
      setError(errorText(err));
      setAdding(false);
    }
  }

  return (
    <Modal
      title="Add a folder"
      jp="フォルダ追加"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} variant="primary" disabled={!ready} busy={adding}>
            Add folder
          </Button>
        </>
      }
    >
      <form id={formId} className="kbform" onSubmit={(e) => void submit(e)}>
        <p className="dim">
          Any folder of .md, .html or .txt files can be a knowledge base. TDZ reads and edits the files where they are; it does not move or copy them, and forgetting the folder later
          leaves them untouched.
        </p>
        <LocationField value={path} onChange={setPath} onCheck={onCheck} autoFocus />
        <TextField label="Name (optional)" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="the folder's own name" maxLength={60} autoComplete="off" />
        {error && (
          <p className="kbform__error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
