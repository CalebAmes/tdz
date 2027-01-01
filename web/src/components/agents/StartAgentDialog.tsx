// START on an agent, when there is something to ask first: how to launch it (once, when
// nothing is saved yet) and which project this run is about — a folder the agent is told to
// work in, optionally in a new git worktree of it. TDZ remembers both for the agent.
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useWords } from '../../hooks/useTheme.ts';
import type { AgentSummary, CreateSessionInput } from '../../../../shared/api.ts';
import { errorText } from '../../api.ts';
import { hasLaunch } from '../../lib/agents.ts';
import { projectProfileFor, usesProjectPlaceholder } from '../../lib/git.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { ProjectField } from '../git/ProjectField.tsx';
import { useProjectChoice } from '../git/useProjectChoice.ts';
import { useAccountChoice } from '../accounts/AccountChoice.tsx';
import { useLaunchChoice } from './LaunchPicker.tsx';
import type { Launch } from './LaunchPicker.tsx';
import './LaunchPicker.css';

/** What the dialog hands to the start: a launch when one was chosen here, a project when one was given. */
export type StartChoice = Partial<Launch> & Pick<CreateSessionInput, 'project' | 'worktree' | 'account'>;

export type StartAgentDialogProps = {
  agent: AgentSummary;
  /** Starts the session; the dialog shows a failure (the server's own words) and stays open. */
  onStart: (choice: StartChoice) => Promise<void>;
  onClose: () => void;
};

export function StartAgentDialog({ agent, onStart, onClose }: StartAgentDialogProps) {
  const words = useWords();
  const formId = useId();
  /** Nothing saved yet: the launch is asked here, once. */
  const asksLaunch = !hasLaunch(agent);
  const launch = useLaunchChoice(agent);
  const project = useProjectChoice(agent);
  const account = useAccountChoice(launch.command, launch.profile?.agent ?? 'custom', [agent.account, launch.profile?.account], { own: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorLine = useRef<HTMLParagraphElement>(null);
  // a refusal is read where the eye is: brought into view whatever the dialog was scrolled to
  useEffect(() => errorLine.current?.scrollIntoView({ block: 'nearest' }), [error]);

  // A command that names {project} cannot run without one (the server refuses it): asked for here.
  const needsProject = launch.command !== null && usesProjectPlaceholder(launch.command) && project.input.project === undefined;
  const ready = launch.launch !== null && project.ready && !needsProject;
  // The stock command only sets $TDZ_PROJECT; a profile of the same kind that hands the folder over is offered in its place.
  const better = launch.command !== null ? projectProfileFor(launch.command, launch.kind, launch.profiles) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      // the launch is sent (and with that remembered) only when it was chosen here
      await onStart({ ...(asksLaunch || launch.changed ? launch.launch : null), ...project.input, ...(account.picked ? { account: account.account } : null) });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      if (project.worktree.input) project.worktree.reveal(); // most refusals are about the branch
    }
  }

  return (
    <Modal
      title={'Start ' + agent.name}
      jp="起動"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} disabled={!ready} busy={busy} className="launch__go">
            ▶ Start
          </Button>
        </>
      }
    >
      <form id={formId} className="launch" onSubmit={(e) => void submit(e)}>
        {asksLaunch ? (
          <>
            <p className="dim">
              Pick what runs in this folder. TDZ remembers it for <strong>{agent.name}</strong>{`, so ${words('START')} is one tap from then on; change it any time on the agent's page.`}
            </p>
            {launch.fields}
          </>
        ) : (
          <p className="launch__with">
            <span className="launch__with-label">starts with</span>
            <span className="mono">{launch.line}</span>
            {launch.changed && <span className="launch__with-note">TDZ remembers this for {agent.name}</span>}
          </p>
        )}
        {account.fields && (
          <div className="newsess__account">
            <span className="field__label" aria-hidden="true">
              Account
            </span>
            {account.fields}
            {account.picked && <p className="field__hint">TDZ remembers this for {agent.name}.</p>}
          </div>
        )}
        <fieldset className="newsess__step">
          <legend className="section-title">
            <span>Project</span>
            <span className="jp">プロジェクト</span>
            <span className={'tag' + (needsProject ? ' tag--amber' : ' tag--dim')}>{needsProject ? 'needed' : 'optional'}</span>
          </legend>
          <ProjectField agent={agent} choice={project} command={launch.command} better={better && { profile: better, onUse: () => launch.chooseProfile(better.id) }} />
        </fieldset>
        {(error ?? launch.loadError) && (
          <p className="launch__error" role="alert" ref={errorLine}>
            {error ?? launch.loadError}
          </p>
        )}
      </form>
    </Modal>
  );
}
