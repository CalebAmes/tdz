// "How should this agent be started?" — the launch profiles as tiles, or a command of its own.
// TDZ remembers the answer for the agent folder (its metadata), so it is asked once: by this
// dialog from the agent's page, and inside the start dialog for an agent that has none yet.
import { useEffect, useId, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useWords } from '../../hooks/useTheme.ts';
import type { AgentKind, AgentSummary, Profile } from '../../../../shared/api.ts';
import { errorText, listProfiles } from '../../api.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { TextField } from '../TextField.tsx';
import { useAccountChoice } from '../accounts/AccountChoice.tsx';
import { ProfileTiles } from '../new-session/ProfileTiles.tsx';
import './LaunchPicker.css';

/** What the person chose: a profile, or a command line of the agent's own. */
export type Launch = { profileId: string } | { command: string };

type LaunchAgent = Pick<AgentSummary, 'name' | 'kind' | 'profileId' | 'command' | 'account'>;

/** "Claude  ·  $ claude -r", "$ aider", or that nothing is chosen yet: what START runs, in one line. */
export function launchLine(agent: Pick<AgentSummary, 'profileId' | 'command'>, profiles: readonly Profile[]): string {
  if (agent.profileId !== null) {
    const profile = profiles.find((p) => p.id === agent.profileId);
    return profile ? profile.name + (profile.command ? '  ·  $ ' + profile.command : '  ·  login shell') : 'profile ' + agent.profileId;
  }
  return agent.command ? '$ ' + agent.command : 'not chosen yet — START asks once';
}

export type LaunchChoice = {
  /** What is chosen right now; null while nothing usable is (no tile picked, or an empty command). */
  launch: Launch | null;
  /** The command line that choice runs ("" for a login shell); null while it is not known. */
  command: string | null;
  /** The kind of agent that choice starts (the profile's; the agent's own for a command of its own). */
  kind: AgentKind;
  /** The chosen profile; undefined for a command of its own, or while it is not known. */
  profile: Profile | undefined;
  /** The choice in one line, as the agent's page prints it ("claude · project  ·  $ claude --add-dir {project}"). */
  line: string;
  /** The tiles and the command box. */
  fields: ReactNode;
  /** The profiles could not be loaded (a command can still be typed). */
  loadError: string | null;
  /** The launch profiles, once loaded ([] when they could not be). */
  profiles: Profile[];
  /** Picks a profile (as a tap on its tile does). */
  chooseProfile: (profileId: string) => void;
  /** What is chosen differs from what the agent has saved: sending it will be remembered. */
  changed: boolean;
};

/** The choice of a launch, starting from what the agent has saved. */
export function useLaunchChoice(agent: LaunchAgent): LaunchChoice {
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [profileId, setProfileId] = useState<string | null>(agent.profileId);
  const [command, setCommand] = useState(agent.command ?? '');
  /** The "command of its own" tile is the chosen one. */
  const [own, setOwn] = useState(agent.profileId === null && !!agent.command);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const aborter = new AbortController();
    listProfiles(aborter.signal)
      .then((list) => setProfiles([...list].sort((a, b) => a.sort - b.sort)))
      .catch((err: unknown) => {
        if (aborter.signal.aborted) return;
        setProfiles([]); // a command can still be typed
        setLoadError('Could not load the profiles — ' + errorText(err));
      });
    return () => aborter.abort();
  }, []);

  const launch: Launch | null = own ? (command.trim() !== '' ? { command: command.trim() } : null) : profileId !== null ? { profileId } : null;
  const chooseProfile = (id: string) => {
    setProfileId(id);
    setOwn(false);
  };
  const changed = launch !== null && ('profileId' in launch ? launch.profileId !== agent.profileId : agent.profileId !== null || launch.command !== agent.command);
  const fields = (
    <>
      {profiles === null ? (
        <p className="dim cursor">loading profiles</p>
      ) : (
        <ProfileTiles
          profiles={profiles}
          selectedId={own ? null : profileId}
          onSelect={(p) => chooseProfile(p.id)}
          label="Launch"
        >
          <button type="button" role="radio" aria-checked={own} className={'profile profile--own agent-' + agent.kind + (own ? ' is-selected' : '')} onClick={() => setOwn(true)}>
            <span className="profile__name">A command of its own</span>
            <span className="profile__cmd mono">{command.trim() ? '$ ' + command.trim() : 'typed below'}</span>
          </button>
        </ProfileTiles>
      )}
      {own && <TextField label="Command" prefix="$" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="claude --model opus" hint="Run through your login shell in the agent's folder." autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={500} />}
    </>
  );
  const profile = own ? undefined : profiles?.find((p) => p.id === profileId);
  return {
    launch,
    command: own ? command.trim() : (profile?.command ?? null),
    kind: profile?.agent ?? agent.kind,
    profile,
    line: launchLine({ profileId: own ? null : profileId, command: own ? command.trim() : null }, profiles ?? []),
    fields,
    loadError,
    profiles: profiles ?? [],
    chooseProfile,
    changed,
  };
}

export type LaunchPickerProps = {
  agent: LaunchAgent;
  /** Saves the choice; the dialog shows a failure and stays open. `account`: the one picked here; undefined when none was. */
  onPick: (launch: Launch, account: string | undefined) => Promise<void>;
  onClose: () => void;
};

/** Changes what START runs for an agent, without starting it. */
export function LaunchPicker({ agent, onPick, onClose }: LaunchPickerProps) {
  const words = useWords();
  const formId = useId();
  const choice = useLaunchChoice(agent);
  const account = useAccountChoice(choice.command, choice.profile?.agent ?? 'custom', [agent.account, choice.profile?.account], { own: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!choice.launch || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onPick(choice.launch, account.picked ? account.account : undefined);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title={'How to start ' + agent.name}
      jp="起動"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} disabled={!choice.launch} busy={busy} className="launch__go">
            Save
          </Button>
        </>
      }
    >
      <form id={formId} className="launch" onSubmit={(e) => void submit(e)}>
        <p className="dim">
          Pick what runs in this folder. TDZ remembers it for <strong>{agent.name}</strong>{`, so ${words('START')} is one tap from then on.`}
        </p>
        {choice.fields}
        {account.fields && (
          <div className="newsess__account">
            <span className="field__label" aria-hidden="true">
              Account
            </span>
            {account.fields}
          </div>
        )}
        {(error ?? choice.loadError) && (
          <p className="launch__error" role="alert">
            {error ?? choice.loadError}
          </p>
        )}
      </form>
    </Modal>
  );
}
