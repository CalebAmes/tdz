// The project an agent is started with: a folder (optional; TDZ remembers the last one per
// agent) and, when it is a git repository, the choice of a new worktree in it.
import { useCallback, useState } from 'react';
import type { AgentSummary, CreateSessionInput } from '../../../../shared/api.ts';
import { displayPath } from '../../lib/sessionState.ts';
import { useSessions } from '../../stores/sessions.tsx';
import type { LocationCheck } from '../new-session/LocationField.tsx';
import { useWorktreeChoice } from './useWorktreeChoice.ts';
import type { WorktreeChoice } from './useWorktreeChoice.ts';

export type ProjectChoice = {
  /** The folder as typed; "" = no project, the agent works in its own folder. */
  value: string;
  setValue: (value: string) => void;
  /** The folder box reporting whether what is typed exists. */
  onCheck: (check: LocationCheck) => void;
  /** The typed folder is known to exist. */
  exists: boolean;
  worktree: WorktreeChoice;
  /** Nothing here stands in the way of a start: no project, or a folder that exists with a usable worktree choice. */
  ready: boolean;
  /** What goes into the start call. */
  input: Pick<CreateSessionInput, 'project' | 'worktree'>;
};

/** "~/code/x/" → "~/code/x"; the roots "/" and "~/" are left alone. */
const trimmed = (path: string) => {
  const p = path.trim();
  return p.length > 2 && p.endsWith('/') ? p.slice(0, -1) : p;
};

/** Starts from the agent's usual project; another agent (the New Session sheet's tiles) starts over from its own. */
export function useProjectChoice(agent: Pick<AgentSummary, 'path' | 'name' | 'project'> | undefined): ProjectChoice {
  const { home } = useSessions();
  const usual = agent?.project ? displayPath(agent.project, home) : '';
  // What was typed belongs to the agent it was typed for: picking another agent shows that one's
  // usual project at once (no render in between with the last agent's folder, or none).
  const [typed, setTyped] = useState<{ of: string | undefined; value: string } | null>(null);
  const value = typed !== null && typed.of === agent?.path ? typed.value : usual;
  const setValue = useCallback((next: string) => setTyped({ of: agent?.path, value: next }), [agent?.path]);
  const [check, setCheck] = useState<LocationCheck>('checking');

  const project = trimmed(value);
  const exists = project !== '' && check === 'exists';
  const worktree = useWorktreeChoice(exists ? project : null, agent?.name ?? '');
  const onCheck = useCallback((c: LocationCheck) => setCheck(c), []);

  return {
    value,
    setValue,
    onCheck,
    exists,
    worktree,
    ready: project === '' || (check !== 'missing' && worktree.problem === null),
    input: project === '' ? {} : { project, ...(worktree.input ? { worktree: worktree.input } : {}) },
  };
}
