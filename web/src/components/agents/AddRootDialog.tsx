import { useCallback, useId, useState } from 'react';
import type { FormEvent } from 'react';
import type { AgentRoot } from '../../../../shared/api.ts';
import { addAgentRoot, errorText } from '../../api.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { LocationField } from '../new-session/LocationField.tsx';
import type { LocationCheck } from '../new-session/LocationField.tsx';
import './AgentDialogs.css';

/** ADD ROOT: a folder box with the same completion as the new-session sheet. Registering only makes TDZ look there. */
export function AddRootDialog({ onAdded, onClose }: { onAdded: (root: AgentRoot) => void; onClose: () => void }) {
  const formId = useId();
  const [folder, setFolder] = useState('~/');
  const [check, setCheck] = useState<LocationCheck>('checking');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onCheck = useCallback((c: LocationCheck) => setCheck(c), []);

  // "~/agents/" → "~/agents"; the roots "/" and "~/" stay as typed (the server refuses them with its own words)
  const path = folder.trim().length > 2 ? folder.trim().replace(/\/+$/, '') : folder.trim();
  const canAdd = !busy && path !== '' && check !== 'missing' && check !== 'checking';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canAdd) return;
    setBusy(true);
    setError(null);
    try {
      onAdded(await addAgentRoot(path));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Add root"
      jp="ルートを追加"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} disabled={!canAdd} busy={busy} className="adlg__go">
            Add root
          </Button>
        </>
      }
    >
      <form id={formId} className="adlg" onSubmit={(e) => void submit(e)}>
        <p>Point TDZ at the folder where you keep your agents — it only reads what is there.</p>
        <p className="dim adlg__small">
          The folder itself and every sub-folder with instructions (AGENTS.md, CLAUDE.md) or skills shows up as an agent. Nothing is moved, copied or linked; TDZ keeps only its own notes (how to launch each one, a note, a colour).
        </p>
        <LocationField value={folder} onChange={setFolder} onCheck={onCheck} autoFocus />
        {error && (
          <p className="adlg__error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
