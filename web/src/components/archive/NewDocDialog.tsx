import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import type { KbEntry } from '../../../../shared/api.ts';
import { ApiError, errorText, writeKbDoc } from '../../api.ts';
import { kindOfPath, newDocContent, newDocPath, parseTags, titleFromName } from '../../lib/kb.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { TextField } from '../TextField.tsx';
import { Toggle } from '../Toggle.tsx';

export type NewDocDialogProps = {
  sourceId: string;
  /** Shown so it is clear where the file will land, e.g. "~/agents/kb". */
  sourceDisplay: string;
  /** The folder to suggest ("" = the top): the one the person is looking at. */
  folder: string;
  /** Paths that are taken. */
  existing: readonly string[];
  /** The name box starts with this (a link to a document that does not exist yet). */
  suggested?: string;
  onCreated: (entry: KbEntry) => void;
  onClose: () => void;
};

/** NEW DOCUMENT: a name (".md" unless another extension is typed), and for markdown an optional front-matter header. */
export function NewDocDialog({ sourceId, sourceDisplay, folder, existing, suggested, onCreated, onClose }: NewDocDialogProps) {
  const formId = useId();
  const [name, setName] = useState(suggested ?? (folder === '' ? '' : folder + '/'));
  const [title, setTitle] = useState('');
  const [withHeader, setWithHeader] = useState(false);
  const [tags, setTags] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = newDocPath('', name);
  // the disk on the person's Mac does not tell "Deploy.md" from "deploy.md": neither do we
  const taken = check.ok && existing.some((p) => p.toLowerCase() === check.path.toLowerCase());
  const markdown = check.ok && kindOfPath(check.path) === 'markdown';
  const problem = name.trim() === '' ? null : !check.ok ? check.reason : taken ? 'There is already a document with that name.' : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!check.ok || taken || creating) return;
    setCreating(true);
    setError(null);
    try {
      const content = newDocContent(check.path, { title, tags: parseTags(tags), frontMatter: withHeader });
      // expected 0 = "only if it does not exist": never writes over a file that appeared meanwhile
      onCreated(await writeKbDoc(sourceId, check.path, content, 0));
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? 'There is already a file with that name.' : errorText(err));
      setCreating(false);
    }
  }

  return (
    <Modal
      title="New document"
      jp="新規文書"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} variant="primary" disabled={!check.ok || taken} busy={creating}>
            Create
          </Button>
        </>
      }
    >
      <form id={formId} className="kbform" onSubmit={(e) => void submit(e)}>
        <TextField
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="deploy-notes"
          hint={check.ok && !taken ? 'Creates ' + sourceDisplay + '/' + check.path : 'A name like deploy-notes, or howto/deploy-notes to put it in a folder. Ends in .md unless you type .html or .txt.'}
          error={problem ?? undefined}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          data-autofocus
        />
        <TextField label="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={check.ok ? titleFromName(check.path) : 'from the name'} maxLength={200} autoComplete="off" />
        {markdown && (
          <>
            <Toggle checked={withHeader} onChange={setWithHeader} label="Start with a header" hint="Front matter at the top of the file: title and tags, which the Archive shows and searches." />
            {withHeader && <TextField label="Tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="ops, howto" hint="Separated by commas or spaces." autoComplete="off" autoCapitalize="off" />}
          </>
        )}
        {error && (
          <p className="kbform__error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
