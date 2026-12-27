// "PROJECT" when starting an agent: the folder the run is about. The agent still starts in its
// own folder — that is where its instructions and skills come from — and is told where to work.
import type { AgentSummary, Profile } from '../../../../shared/api.ts';
import { usesProjectPlaceholder } from '../../lib/git.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { Button } from '../Button.tsx';
import { LocationField } from '../new-session/LocationField.tsx';
import type { ProjectChoice } from './useProjectChoice.ts';
import { WorktreeChoiceRow, worktreeTarget } from './WorktreeChoice.tsx';
import './git.css';

export type ProjectFieldProps = {
  agent: Pick<AgentSummary, 'name' | 'display'>;
  choice: ProjectChoice;
  /** The command line this start runs, when known: to say whether it hands the folder to the agent itself. */
  command: string | null;
  /** A profile of the same kind whose command names {project}, to offer when `command` does not (see projectProfileFor). */
  better?: { profile: Profile; onUse: () => void } | null;
};

export function ProjectField({ agent, choice, command, better = null }: ProjectFieldProps) {
  const { home } = useSessions();
  const { worktree } = choice;
  // The folder the agent is told: the typed one, or — with a new worktree — the same sub-folder inside that.
  const target = worktree.input && worktree.info ? worktreeTarget(worktree.info, worktree.input.branch, choice.value, home) : choice.value.trim().replace(/(.)\/+$/, '$1');
  const named = command !== null && usesProjectPlaceholder(command);
  return (
    <div className="project">
      <LocationField
        value={choice.value}
        onChange={choice.setValue}
        onCheck={choice.onCheck}
        label="Project folder"
        emptyHint={named ? 'Needed: this command hands {project} to the agent.' : 'Optional. Left empty, ' + agent.name + ' works in its own folder.'}
      />
      {choice.exists && (
        <>
          <WorktreeChoiceRow choice={worktree} cwd={choice.value} purpose="project" />
          <p className="project__how">
            {agent.name} starts in its own folder ({agent.display}) and is told to work in <span className="mono">{target}</span>: that is <code>$TDZ_PROJECT</code> for it{named ? ', and ' : '.'}
            {named && (
              <>
                <code>{'{project}'}</code> in its command.
              </>
            )}
          </p>
          {command !== null &&
            !named &&
            (better ? (
              // the stock command only sets the variable: a CLI that is not told the folder stays where it started
              <div className="project__better">
                <p>
                  <span className="mono">$ {command || 'login shell'}</span> does not tell the agent about the folder; it can only read <code>$TDZ_PROJECT</code>.
                </p>
                <Button size="sm" onClick={better.onUse}>
                  Use “{better.profile.name}” instead
                </Button>
                <span className="project__better-cmd mono">$ {better.profile.command}</span>
              </div>
            ) : (
              <p className="project__quiet">
                This command does not use <code>{'{project}'}</code>; the agent can still read <code>$TDZ_PROJECT</code>.
              </p>
            ))}
        </>
      )}
    </div>
  );
}
