// The top of an agent's page: who it is (name in its colour, folder, launch kind), START
// SESSION, and TDZ's own notes about the folder, edited in place — how to launch it, a note, a
// colour, hidden or not. None of this touches the person's files.
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { useQuiet } from '../../hooks/useTheme.ts';
import type { AgentMetaInput, AgentSummary, Profile } from '../../../../shared/api.ts';
import { accountCliOf } from '../../../../shared/command.ts';
import { listProfiles } from '../../api.ts';
import { accountsOf, presetAccount } from '../../lib/accounts.ts';
import { hasLaunch } from '../../lib/agents.ts';
import { displayPath } from '../../lib/sessionState.ts';
import { useAccounts } from '../../stores/accounts.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { AgentTag } from '../AgentTag.tsx';
import { Button } from '../Button.tsx';
import { Sprite } from '../Sprite.tsx';
import { characterOf } from '../characters.ts';
import { launchLine } from './LaunchPicker.tsx';
import { NoteField } from './NoteField.tsx';
import { PathText } from './PathText.tsx';
import './AgentHeader.css';

/** The colours on offer: the palette's accents and the agent kinds' colours (hex, as the server stores them). */
export const AGENT_COLOURS = ['#ff4a3d', '#ff5c8a', '#d98c98', '#ffb03a', '#4fd1a0', '#8aa6ad', '#ff8552', '#8fb4c4', '#c9d6a3', '#c7a0d0', '#ece3d3'];

export type AgentHeaderProps = {
  agent: AgentSummary;
  /** Running sessions, counted from the live list. */
  live: number;
  onStart: () => void;
  /** Opens the start dialog: to start it on a project folder (and in a new worktree of it). */
  onStartWith: () => void;
  starting: boolean;
  /** Opens the launch picker to change what START runs. */
  onChooseLaunch: () => void;
  /** Saves a change to TDZ's notes about the folder. */
  onMeta: (patch: Omit<AgentMetaInput, 'path'>) => void;
};

export function AgentHeader({ agent, live, onStart, onStartWith, starting, onChooseLaunch, onMeta }: AgentHeaderProps) {
  const { home } = useSessions();
  const [colouring, setColouring] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);

  // only for the saved profile's name and command; the id alone says little
  useEffect(() => {
    if (agent.profileId === null) return;
    const aborter = new AbortController();
    listProfiles(aborter.signal)
      .then(setProfiles)
      .catch(() => {
        // the line then shows the profile's id
      });
    return () => aborter.abort();
  }, [agent.profileId]);

  const quiet = useQuiet();
  const launch = launchLine(agent, profiles);
  const profile = profiles.find((p) => p.id === agent.profileId);
  const choices = accountsOf(useAccounts(), accountCliOf(profile?.command ?? agent.command ?? '', profile?.agent ?? 'custom'));
  const account = choices.length > 1 ? presetAccount(choices, [agent.account, profile?.account], null) : null;

  return (
    <header className="ahead" style={{ '--agent-color': agent.color } as CSSProperties}>
      {/* who runs here: the character of the launch kind (the house cat until one is chosen), at work while a session is live */}
      <div className="ahead__stage" aria-hidden="true">
        <Sprite character={hasLaunch(agent) ? characterOf(agent.kind) : undefined} state={live > 0 ? 'working' : 'idle'} scale={3} />
      </div>
      <div className="ahead__body">
        <Link to="/agents" className="ahead__crumb">
          ← Agents
        </Link>
        <div className="ahead__title">
          <h1>{agent.name}</h1>
          {agent.depth === 0 && <span className="tag">root</span>}
          {hasLaunch(agent) && <AgentTag agent={agent.kind} account={account?.id} />}
          {live > 0 && <span className="tag accent-jade">{live} live</span>}
          {agent.hidden && <span className="tag tag--dim">hidden</span>}
        </div>
        <PathText path={agent.display} className="ahead__path" />
        <NoteField value={agent.note} onSave={(note) => onMeta({ note })} />

        <div className="ahead__launch">
          <Button variant="primary" className="ahead__start" onClick={onStart} busy={starting} title="Open a terminal in this folder">
            ▶ Start session
          </Button>
          <div className="ahead__with">
            <span className="ahead__with-label">starts with</span>
            <span className={'ahead__with-what mono' + (hasLaunch(agent) ? '' : ' is-unset')}>{(!quiet || hasLaunch(agent) ? launch : 'not chosen yet') + (account ? '  ·  ' + account.name : '')}</span>
          </div>
          <Button size="sm" onClick={onChooseLaunch}>
            {hasLaunch(agent) ? 'Change' : 'Choose'}
          </Button>
        </div>
        {/* the folder its runs are about: the agent starts here, in its own folder, and is told to work there */}
        <div className="ahead__project">
          <div className="ahead__with">
            <span className="ahead__with-label">works on</span>
            {agent.project ? <PathText path={displayPath(agent.project, home)} className="ahead__project-path" /> : <span className="ahead__with-what ahead__project-none">its own folder</span>}
          </div>
          {agent.project ? (
            <Button size="sm" onClick={() => onMeta({ project: null })} title="Forget this project: START is one tap again. The folder is not touched.">
              Forget
            </Button>
          ) : (
            <Button size="sm" onClick={onStartWith} title="Start it on a project folder, optionally in a new git worktree">
              Start on a project…
            </Button>
          )}
        </div>

        <div className="ahead__meta">
          <button type="button" className="ahead__colour" aria-expanded={colouring} onClick={() => setColouring(!colouring)}>
            <span className="ahead__swatch" aria-hidden="true" />
            Color</button>
          <Button size="sm" onClick={() => onMeta({ hidden: !agent.hidden })} title={agent.hidden ? 'List it on the Agents page again' : 'Keep it off the Agents page (still reachable behind SHOW HIDDEN). Nothing on disk changes.'}>
            {agent.hidden ? 'Unhide' : 'Hide'}
          </Button>
        </div>
        {colouring && (
          <div className="ahead__colours" role="radiogroup" aria-label="Color">
            {AGENT_COLOURS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={agent.color.toLowerCase() === c}
                aria-label={c}
                className={'ahead__pick' + (agent.color.toLowerCase() === c ? ' is-selected' : '')}
                style={{ background: c }}
                onClick={() => {
                  onMeta({ color: c });
                  setColouring(false);
                }}
              />
            ))}
          </div>
        )}
      </div>
    </header>
  );
}
