// The "git · …" row under a folder box: one quiet line saying which checkout the folder is in,
// opening to the choice of working in a new worktree instead (the state is useWorktreeChoice).
import { useEffect, useRef, useState } from 'react';
import type { GitInfo } from '../../../../shared/api.ts';
import { expandHome } from '../../lib/agents.ts';
import { branchLabel, branchNameProblem, gitSummary, worktreeFolder, worktreeRoot } from '../../lib/git.ts';
import { displayPath } from '../../lib/sessionState.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { Fold } from '../Fold.tsx';
import { TextField } from '../TextField.tsx';
import { Toggle } from '../Toggle.tsx';
import { ForkIcon } from './GitMark.tsx';
import type { WorktreeChoice } from './useWorktreeChoice.ts';
import './git.css';

/** "⑂ git · tdz · main · clean": which checkout a folder is in, the last word amber when there are uncommitted changes. */
export function GitLine({ info }: { info: GitInfo }) {
  const parts = gitSummary(info);
  const state = parts.pop();
  return (
    <span className="gitline">
      <ForkIcon />
      {parts.join(' · ')} · <span className={info.dirty ? 'gitline__dirty' : 'gitline__clean'}>{state}</span>
    </span>
  );
}

export type WorktreeChoiceRowProps = {
  choice: WorktreeChoice;
  /** The folder as typed. */
  cwd: string;
  /** 'session': the session itself starts in the new worktree. 'project': an agent, which starts in its own folder, is told to work there. */
  purpose: 'session' | 'project';
};

/**
 * Where in the new worktree the work happens: the same sub-folder as the typed folder is inside
 * its checkout (the worktree's top for the checkout's own top). For the preview here, and for
 * whoever explains the start.
 */
export function worktreeTarget(info: GitInfo, branch: string, cwd: string, home: string | null): string {
  return displayPath(worktreeFolder(info, branch, home ? expandHome(cwd, home) : cwd), home);
}

export function WorktreeChoiceRow({ choice, cwd, purpose }: WorktreeChoiceRowProps) {
  const { home } = useSessions();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // the server refused what was chosen here: open up and come into view, wherever the sheet was scrolled to
  useEffect(() => {
    if (choice.revealed === 0) return;
    setOpen(true);
    // once it has opened: its top — the branch name is the first thing in it — to the top of the sheet
    const frame = requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(frame);
  }, [choice.revealed]);
  const { info } = choice;
  if (info === null) return null;

  const here = branchLabel(info.branch, info.head);
  const others = (choice.branches?.branches ?? []).filter((b) => b !== info.branch);
  const root = displayPath(info.root, home);
  const named = branchNameProblem(choice.branch) === null;
  const made = displayPath(worktreeRoot(info, choice.branch), home);
  const target = worktreeTarget(info, choice.branch, cwd, home);
  return (
    <Fold
      ref={box}
      className={'gitrow' + (choice.on ? ' gitrow--on' : '')}
      open={open}
      onToggle={() => setOpen(!open)}
      summary={<GitLine info={info} />}
      // closed, the row still says what will happen; open, the fields below say it
      aside={open ? undefined : choice.on ? <span className="gitrow__chosen">new worktree · {choice.branch}</span> : 'new worktree?'}
    >
      <div className="accent-pink">
        <Toggle
          checked={choice.on}
          onChange={choice.setOn}
          label="Work in a new worktree"
          hint={'A fresh checkout on a new branch, next to the repository: what is going on in ' + root + ' stays as it is.'}
        />
      </div>
      {choice.on && (
        <>
          <TextField
            label="New branch"
            value={choice.branch}
            onChange={(e) => choice.setBranch(e.target.value)}
            error={choice.problem ?? undefined}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={200}
          />
          <label className="field gitbase">
            <span className="field__label">Starts from</span>
            <span className="field__box">
              <select className="field__input gitbase__select" value={choice.base} onChange={(e) => choice.setBase(e.target.value)}>
                <option value="">{here} (where this folder is now)</option>
                {others.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </span>
          </label>
          <p className="gitrow__where">
            <span className="gitrow__where-label">Will be created in</span>
            {/* a name git would not take has no folder to show */}
            <span className="mono">{named ? made : '—'}</span>
          </p>
          {/* (for an agent's project, the line under this row says where it is told to work) */}
          {purpose === 'session' && named && target !== made && (
            <p className="gitrow__note">
              The session starts in the same sub-folder there: <span className="mono">{target}</span>
            </p>
          )}
          {info.dirty && choice.base === '' && <p className="gitrow__note">The uncommitted changes stay in {root}: the new worktree starts from the last commit.</p>}
        </>
      )}
    </Fold>
  );
}
