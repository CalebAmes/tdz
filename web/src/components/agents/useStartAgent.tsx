// START on an agent: a session in its folder with the launch it has saved. One tap when there
// is nothing to ask; the start dialog when no launch is saved yet (asked once), or when the
// agent is usually started on a project (the folder and the worktree choice are per start).
import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AbsPath, AgentSummary } from '../../../../shared/api.ts';
import { errorText, startAgentSession } from '../../api.ts';
import { hasLaunch } from '../../lib/agents.ts';
import { useAgents } from '../../stores/agents.tsx';
import { useSessions } from '../../stores/sessions.tsx';
import { useToast } from '../Toaster.tsx';
import { estimateTerminalSize } from '../terminal/estimate.ts';
import { StartAgentDialog } from './StartAgentDialog.tsx';
import type { StartChoice } from './StartAgentDialog.tsx';

export type StartAgent = {
  /** Starts a session from the agent and opens its terminal; asks first when no launch is saved or it has a usual project. */
  start: (agent: AgentSummary) => void;
  /** Always asks first: the way to start an agent on a project. */
  startWith: (agent: AgentSummary) => void;
  /** The folder a start is under way for, to disable its button. */
  starting: AbsPath | null;
  /** The start dialog, when it is open. Render it once, anywhere in the page. */
  dialog: ReactNode;
};

export function useStartAgent(): StartAgent {
  const navigate = useNavigate();
  const notify = useToast();
  const { upsert } = useSessions();
  const { refresh } = useAgents();
  const [starting, setStarting] = useState<AbsPath | null>(null);
  const [asking, setAsking] = useState<AgentSummary | null>(null);

  const launch = useCallback(
    async (agent: AgentSummary, chosen: StartChoice = {}) => {
      const session = await startAgentSession({ path: agent.path, ...chosen, ...estimateTerminalSize() });
      upsert(session);
      // the server remembered something for the agent: its launch (and kind tag), or its project
      if (Object.keys(chosen).length > 0) void refresh();
      navigate('/sessions/' + session.id);
    },
    [upsert, refresh, navigate],
  );

  const start = useCallback(
    (agent: AgentSummary) => {
      if (!hasLaunch(agent) || agent.project) {
        setAsking(agent);
        return;
      }
      setStarting(agent.path);
      launch(agent)
        .catch((err: unknown) => notify('Could not start ' + agent.name + ' — ' + errorText(err)))
        .finally(() => setStarting(null));
    },
    [launch, notify],
  );

  const dialog = asking ? <StartAgentDialog agent={asking} onStart={(chosen) => launch(asking, chosen)} onClose={() => setAsking(null)} /> : null;
  return { start, startWith: setAsking, starting, dialog };
}
