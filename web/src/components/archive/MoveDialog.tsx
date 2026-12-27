import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import type { KbEntry } from '../../../../shared/api.ts';
import { ApiError, errorText, moveKbDoc } from '../../api.ts';
import { extOf, moveTargetPath } from '../../lib/kb.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { TextField } from '../TextField.tsx';

export type MoveDialogProps = {
  sourceId: string;
  sourceDisplay: string;
  /** The document's current path. */
  path: string;
  existing: readonly string[];
  onMoved: (entry: KbEntry) => void | Promise<void>;
  onClose: () => void;
};

/** RENAME / MOVE: the document's whole path in one box — change the name, or the folders in front of it. */
export function MoveDialog({ sourceId, sourceDisplay, path, existing, onMoved, onClose }: MoveDialogProps) {
  const formId = useId();
  const [typed, setTyped] = useState(path);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = moveTargetPath(typed);
  const same = check.ok && check.path === path;
  // a change of capitals only ("Deploy.md" → "deploy.md") is a rename of the same file, not a clash
  const taken = check.ok && !same && check.path.toLowerCase() !== path.toLowerCase() && existing.some((p) => p.toLowerCase() === check.path.toLowerCase());
  const problem = !check.ok ? check.reason : taken ? 'There is already a file with that name.' : null;
  const newKind = check.ok && extOf(check.path) !== extOf(path);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!check.ok || same || taken || moving) return;
    setMoving(true);
    setError(null);
    try {
      await onMoved(await moveKbDoc(sourceId, path, check.path));
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? 'There is already a file with that name.' : errorText(err));
      setMoving(false);
    }
  }

  return (
    <Modal
      title="Rename / move"
      jp="移動"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} variant="primary" disabled={!check.ok || same || taken} busy={moving}>
            Move
          </Button>
        </>
      }
    >
      <form id={formId} className="kbform" onSubmit={(e) => void submit(e)}>
        <TextField
          label={'Path in ' + sourceDisplay}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          hint={newKind && !problem ? 'The ending changes: the file will be read as another kind of document.' : 'Change the name, or put folders in front of it (howto/deploy.md). Folders are made as needed.'}
          error={problem ?? undefined}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          data-autofocus
        />
        <p className="dim">Links in other documents that point at the old path are not rewritten.</p>
        {error && (
          <p className="kbform__error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
