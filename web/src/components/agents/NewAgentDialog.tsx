// NEW AGENT under a root: a folder name, and before anything is written, the exact list of what
// will be created. The list is not a guess at the server's defaults: what is shown is what is
// sent (NewAgentInput.instructionName / linkNames).
import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import type { AgentDetail, AgentRoot, AgentSummary } from '../../../../shared/api.ts';
import { createAgent, errorText, getAgentDetail, getContextSettings } from '../../api.ts';
import { relPathProblem, rootHabit } from '../../lib/agents.ts';
import type { InstructionHabit } from '../../lib/agents.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { TextField } from '../TextField.tsx';
import './AgentDialogs.css';

export type NewAgentDialogProps = {
  root: AgentRoot;
  /** The agents already known under this root, to say so before the server has to. */
  existing: AgentSummary[];
  onCreated: (agent: AgentDetail) => void;
  onClose: () => void;
};

export function NewAgentDialog({ root, existing, onCreated, onClose }: NewAgentDialogProps) {
  const formId = useId();
  /** The instruction names on offer, and the root's own arrangement as the starting choice. */
  const [habit, setHabit] = useState<(InstructionHabit & { names: string[] }) | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [real, setReal] = useState('');
  const [links, setLinks] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const aborter = new AbortController();
    // the root's own cascade is only wanted for its habit; without it the defaults still stand
    Promise.all([getContextSettings(aborter.signal), getAgentDetail(root.path, aborter.signal).catch(() => null)])
      .then(([settings, detail]) => {
        const h = { names: settings.instructionNames, ...rootHabit(settings.instructionNames, detail?.levels[0]?.instructions[0]) };
        setHabit(h);
        setReal(h.real);
        setLinks(h.links);
      })
      .catch((err: unknown) => {
        if (!aborter.signal.aborted) setLoadError(errorText(err));
      });
    return () => aborter.abort();
  }, [root.path]);

  const relPath = name.trim().replace(/^\/+|\/+$/g, '');
  const taken = existing.some((a) => a.relPath.toLowerCase() === relPath.toLowerCase());
  const problem = relPath === '' ? null : (relPathProblem(relPath) ?? (taken ? 'That folder is already an agent' : null));
  const canCreate = habit !== null && !busy && relPath !== '' && problem === null;
  /** The folder to be made, once the name is one that can be; until then the plan stays blank rather than list paths that will not be created. */
  const folder = relPath !== '' && problem === null ? root.display + '/' + relPath : null;

  function chooseReal(next: string) {
    setReal(next);
    setLinks((prev) => prev.filter((n) => n !== next));
  }
  const toggleLink = (n: string) => setLinks((prev) => (prev.includes(n) ? prev.filter((x) => x !== n) : [...prev, n]));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canCreate) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await createAgent({ rootId: root.id, relPath, instructionName: real, linkNames: links }));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title="New agent"
      jp="新しいエージェント"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} disabled={!canCreate} busy={busy} className="adlg__go">
            Create
          </Button>
        </>
      }
    >
      <form id={formId} className="adlg" onSubmit={(e) => void submit(e)}>
        <TextField label="Folder" prefix={root.display + '/'} value={name} onChange={(e) => setName(e.target.value)} error={problem ?? undefined} hint="The agent is this folder: letters, digits, . - and _ (a path works too: team/neon)." placeholder="neon" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={120} data-autofocus />

        {loadError && (
          <p className="adlg__error" role="alert">
            Could not read the settings — {loadError}
          </p>
        )}
        {habit === null && !loadError && <p className="dim cursor">reading the root</p>}
        {habit && (
          <>
            {habit.names.length > 1 && (
              <div className="field">
                <span className="field__label">Instructions file</span>
                <div className="adlg__choices" role="radiogroup" aria-label="Instructions file">
                  {habit.names.map((n) => (
                    <button key={n} type="button" role="radio" aria-checked={n === real} className={'adlg__choice mono' + (n === real ? ' is-selected' : '')} onClick={() => chooseReal(n)}>
                      {n}
                    </button>
                  ))}
                </div>
                <div className="adlg__choices" role="group" aria-label="Also as links">
                  {habit.names
                    .filter((n) => n !== real)
                    .map((n) => (
                      <button key={n} type="button" role="checkbox" aria-checked={links.includes(n)} className={'adlg__choice adlg__choice--check mono' + (links.includes(n) ? ' is-selected' : '')} onClick={() => toggleLink(n)}>
                        + {n} as a link
                      </button>
                    ))}
                </div>
                <p className="field__hint">Set the way {root.label} does it; change it if this agent should differ.</p>
              </div>
            )}

            <div className="adlg__plan" aria-label="What will be created">
              <span className="adlg__plan-title">Will be created</span>
              {folder === null ? (
                <span className="adlg__plan-note">{relPath === '' ? 'Type a folder name to see the files.' : 'Nothing, with this name — see the field above.'}</span>
              ) : (
                <ul className="mono">
                  <li>
                    <span className="adlg__plan-what">{folder}/</span>
                    <span className="adlg__plan-note">the folder, unless it is there already</span>
                  </li>
                  <li>
                    <span className="adlg__plan-what">
                      {folder}/{real}
                    </span>
                    <span className="adlg__plan-note">instructions, from a short template</span>
                  </li>
                  {links.map((n) => (
                    <li key={n}>
                      <span className="adlg__plan-what">
                        {folder}/{n} → {real}
                      </span>
                      <span className="adlg__plan-note">a link, so the other CLI reads the same file</span>
                    </li>
                  ))}
                </ul>
              )}
              <span className="adlg__plan-foot">Nothing else. An existing file is never overwritten.</span>
            </div>
          </>
        )}
        {error && (
          <p className="adlg__error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
