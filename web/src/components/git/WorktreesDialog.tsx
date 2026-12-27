// The worktrees of one repository: where each is, what branch it holds, whether it has
// uncommitted changes or sessions at work in it — and the two things to do with one: open a
// session there, or remove it. Removing is the server's call: it refuses a worktree with
// uncommitted changes or live sessions and says why; only then is "remove anyway" offered, as a
// second step that says what will be lost. The main checkout can never be removed from here.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Worktree } from '../../../../shared/api.ts';
import { ApiError, errorText, listWorktrees, removeWorktree } from '../../api.ts';
import { useNewSessionLink } from '../../hooks/useNewSessionLink.ts';
import { useVisiblePoll } from '../../hooks/useVisiblePoll.ts';
import { branchLabel } from '../../lib/git.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { PathText } from '../agents/PathText.tsx';
import { ForkIcon } from './GitMark.tsx';
import './git.css';

/** How often the list is read again while the dialog is open: agents commit, sessions come and go. */
const REFRESH_MS = 5000;

/**
 * Where a removal stands for one worktree: asked about, under way, refused by the server (with its
 * reason), or asked about again with force. `forceable`: the refusal is the one "remove anyway"
 * answers — uncommitted changes or sessions in it — and not some other failure.
 */
type Removal = { path: string; step: 'ask' | 'busy' | 'refused' | 'ask-force'; reason?: string; forceable?: boolean };

export type WorktreesDialogProps = {
  /** Any folder inside the repository. */
  dir: string;
  onClose: () => void;
};

export function WorktreesDialog({ dir, onClose }: WorktreesDialogProps) {
  const openNew = useNewSessionLink();
  const [list, setList] = useState<Worktree[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  // an answer asked for before a removal is older than what is on screen: dropped
  const generation = useRef(0);

  const load = useCallback(() => {
    const mine = generation.current;
    listWorktrees(dir)
      .then((worktrees) => {
        if (mine !== generation.current) return;
        setList(worktrees);
        setError(null);
      })
      .catch((err: unknown) => {
        if (mine === generation.current) setError(errorText(err));
      });
  }, [dir]);
  useEffect(load, [load]);
  useVisiblePoll(load, REFRESH_MS);

  async function remove(worktree: Worktree, force: boolean) {
    setRemoval({ path: worktree.path, step: 'busy' });
    try {
      await removeWorktree(worktree.path, force);
      generation.current++;
      setList((l) => l?.filter((w) => w.path !== worktree.path) ?? null);
      setRemoval(null);
      load();
    } catch (err) {
      // 409 to a plain removal: it has uncommitted changes or sessions in it
      const forceable = err instanceof ApiError && err.status === 409 && !force;
      setRemoval({ path: worktree.path, step: 'refused', reason: errorText(err), forceable });
      if (!forceable) load(); // something else is wrong: show what is there now
    }
  }

  const main = list?.find((w) => w.main);
  return (
    <Modal title="Worktrees" jp="ワークツリー" accent="steel" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      <div className="wtrees">
        {main && (
          <p className="wtrees__lead dim">
            Checkouts of <PathText path={main.display} className="wtrees__repo" />. New ones are made when a session starts "in a new worktree".
          </p>
        )}
        {error && (
          <p className="wtrees__error" role="alert">
            {list === null ? 'Could not read the worktrees — ' : 'Could not refresh — '}
            {error}
          </p>
        )}
        {list === null && !error && <p className="dim cursor">reading</p>}
        {list !== null && (
          <ul className="wtrees__list">
            {list.map((w) => (
              <WorktreeRow
                key={w.path}
                worktree={w}
                removal={removal?.path === w.path ? removal : null}
                onOpen={() => {
                  onClose(); // one sheet at a time: the new-session sheet takes this one's place
                  openNew(w.path);
                }}
                // (the server's reason — it names the files — goes along into the second question)
                onAsk={(step) => setRemoval(step === null ? null : { path: w.path, step, reason: step === 'ask-force' && removal?.path === w.path ? removal.reason : undefined })}
                onRemove={(force) => void remove(w, force)}
              />
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

type RowProps = {
  worktree: Worktree;
  removal: Removal | null;
  onOpen: () => void;
  /** Moves the removal question for this row: asked, asked with force, or dropped (null). */
  onAsk: (step: 'ask' | 'ask-force' | null) => void;
  onRemove: (force: boolean) => void;
};

function WorktreeRow({ worktree: w, removal, onOpen, onAsk, onRemove }: RowProps) {
  const branch = branchLabel(w.branch, w.head);
  return (
    <li className={'wtree' + (w.main ? ' wtree--main' : '')}>
      <div className="wtree__top">
        <span className="wtree__branch mono" title={branch}>
          <ForkIcon size={14} />
          <span className="wtree__branch-name">{branch}</span>
        </span>
        {w.main && <span className="tag tag--dim">main checkout</span>}
        {w.locked && (
          <span className="tag tag--dim" title="git worktree lock: git will not remove or prune it">
            locked
          </span>
        )}
        {w.dirty && <span className="tag tag--amber">uncommitted changes</span>}
        {w.liveSessions > 0 && (
          <span className="tag accent-jade">
            {w.liveSessions} live {w.liveSessions === 1 ? 'session' : 'sessions'}
          </span>
        )}
      </div>
      <PathText path={w.display} className="wtree__path" />

      {removal === null || removal.step === 'busy' ? (
        <div className="wtree__actions">
          <Button size="sm" onClick={onOpen} disabled={removal !== null}>
            Open a session here
          </Button>
          {!w.main && (
            <Button size="sm" variant="danger" onClick={() => onAsk('ask')} busy={removal?.step === 'busy'} aria-label={'Remove the worktree ' + w.display}>
              Remove
            </Button>
          )}
        </div>
      ) : removal.step === 'ask' ? (
        <div className="wtree__ask" role="group" aria-label={'Remove the worktree ' + w.display + '?'}>
          <p>
            Remove this folder? The branch <strong className="mono">{branch}</strong> and its commits are kept.
          </p>
          <div className="wtree__actions">
            <Button size="sm" onClick={() => onAsk(null)}>
              Keep it
            </Button>
            <Button size="sm" variant="danger" onClick={() => onRemove(false)}>
              Remove
            </Button>
          </div>
        </div>
      ) : removal.step === 'refused' ? (
        <div className="wtree__ask wtree__ask--refused" role="alert">
          <p>
            <strong>{removal.forceable ? 'Not removed' : 'Could not remove it'}</strong> — {removal.reason}
          </p>
          <div className="wtree__actions">
            <Button size="sm" onClick={() => onAsk(null)}>
              {removal.forceable ? 'Leave it' : 'OK'}
            </Button>
            {removal.forceable && (
              <Button size="sm" variant="danger" onClick={() => onAsk('ask-force')}>
                Remove anyway…
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="wtree__ask wtree__ask--force" role="alertdialog" aria-label={'Remove ' + w.display + ' with everything in it?'}>
          <div className="hazard wtree__hazard" aria-hidden="true" />
          <p>
            <strong>Everything that is not committed in this folder will be lost</strong>
            {w.liveSessions > 0 ? ', and the sessions working in it lose their folder' : ''}. There is no trash for this and no undo. The branch and its commits are kept.
          </p>
          {removal.reason && <p className="wtree__reason mono">{removal.reason}</p>}
          <div className="wtree__actions">
            <Button size="sm" onClick={() => onAsk(null)} data-autofocus>
              Keep it
            </Button>
            <Button size="sm" variant="danger" onClick={() => onRemove(true)}>
              Delete the folder and its changes
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
