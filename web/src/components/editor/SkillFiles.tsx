// The files of one skill folder, as a small list beside the editor: SKILL.md first, then the
// rest, and a way to add one. No tree and no browsing beyond the folder: a skill is a few files.
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { AbsPath, Skill } from '../../../../shared/api.ts';
import { errorText } from '../../api.ts';
import { isValidFileName, joinPath } from '../../lib/agents.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { TextField } from '../TextField.tsx';

export type SkillFilesProps = {
  skill: Pick<Skill, 'name' | 'dir' | 'display' | 'files' | 'editable'>;
  /** The file open in the editor. */
  current: AbsPath;
  onOpen: (path: AbsPath) => void;
  onNewFile: () => void;
};

export function SkillFiles({ skill, current, onOpen, onNewFile }: SkillFilesProps) {
  const all = ['SKILL.md', ...skill.files];
  return (
    <nav className="sfiles" aria-label="Files of this skill">
      <span className="sfiles__title mono" title={skill.display}>
        {skill.name}/
      </span>
      <ul className="sfiles__list">
        {all.map((name) => {
          const path = joinPath(skill.dir, name);
          const open = path === current;
          return (
            <li key={name}>
              <button type="button" className={'sfiles__file mono' + (open ? ' is-current' : '')} aria-current={open ? 'page' : undefined} onClick={() => onOpen(path)}>
                {name}
              </button>
            </li>
          );
        })}
      </ul>
      {skill.editable && (
        <button type="button" className="sfiles__new" onClick={onNewFile}>
          + New file
        </button>
      )}
    </nav>
  );
}

/** Asks for the name of a new file in the skill folder. */
export function NewFileDialog({ skill, onCreate, onClose }: { skill: Pick<Skill, 'name' | 'files'>; onCreate: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  const taken = ['SKILL.md', ...skill.files].some((f) => f.toLowerCase() === trimmed.toLowerCase());
  const problem = trimmed === '' ? null : !isValidFileName(trimmed) ? 'A file name with an extension, e.g. notes.md (letters, digits, . _ -)' : taken ? 'There is already a file with this name' : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (problem || trimmed === '' || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate(trimmed);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title="New file"
      kind="alert"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="newfile-form" disabled={trimmed === '' || problem !== null} busy={busy}>
            Create
          </Button>
        </>
      }
    >
      <form id="newfile-form" onSubmit={(e) => void submit(e)}>
        <TextField label="File name" prefix={skill.name + '/'} value={name} onChange={(e) => setName(e.target.value)} error={problem ?? error ?? undefined} hint="Text files only: .md, .txt, .json, .yaml, .toml…" placeholder="notes.md" autoComplete="off" autoCapitalize="off" spellCheck={false} data-autofocus maxLength={100} />
      </form>
    </Modal>
  );
}
