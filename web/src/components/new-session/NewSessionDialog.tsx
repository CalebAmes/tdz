import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { AbsPath, AgentSummary, Location, Profile, Settings } from '../../../../shared/api.ts';
import { accountCliOf } from '../../../../shared/command.ts';
import { createSession, errorText, forgetLocation, getSettings, listLocations, listProfiles, startAgentSession } from '../../api.ts';
import type { NewSessionRouteState } from '../../hooks/useNewSessionLink.ts';
import { hasLaunch } from '../../lib/agents.ts';
import { projectProfileFor, usesProjectPlaceholder } from '../../lib/git.ts';
import { displayPath } from '../../lib/sessionState.ts';
import { folderInBox, HOME, opensShell } from '../../lib/startFolder.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { useAgents } from '../../stores/agents.tsx';
import { useAccountChoice } from '../accounts/AccountChoice.tsx';
import { AgentPicker } from '../agents/AgentPicker.tsx';
import { Button } from '../Button.tsx';
import { Fold } from '../Fold.tsx';
import { ProjectField } from '../git/ProjectField.tsx';
import { useProjectChoice } from '../git/useProjectChoice.ts';
import { useWorktreeChoice } from '../git/useWorktreeChoice.ts';
import { WorktreeChoiceRow } from '../git/WorktreeChoice.tsx';
import { Modal } from '../Modal.tsx';
import { TextField } from '../TextField.tsx';
import { estimateTerminalSize } from '../terminal/estimate.ts';
import { LocationField } from './LocationField.tsx';
import { ProfileTiles } from './ProfileTiles.tsx';
import type { LocationCheck } from './LocationField.tsx';
import { useWords } from '../../hooks/useTheme.ts';
import './NewSession.css';

const LAST_PROFILE_KEY = 'tdz.new.profile';
const LAST_LOCATION_KEY = 'tdz.new.location';

function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage can be blocked
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // not remembered; the launch itself is unaffected
  }
}

/** "~/code/x/" -> "~/code/x"; the roots "/" and "~/" are left alone. */
function withoutTrailingSlash(path: string): string {
  const p = path.trim();
  return p.length > 2 && p.endsWith('/') ? p.slice(0, -1) : p;
}

type Loaded = { profiles: Profile[]; locations: Location[]; settings: Settings };

/** The new-session flow: pick a profile, pick a folder, launch, and land in the new terminal. */
export function NewSessionDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const words = useWords();
  const { upsert, home } = useSessions();
  const { roots, agents, refresh: refreshAgents } = useAgents();
  const formId = useId();
  // opened for one folder ("open a session here" on a worktree): that folder instead of the last one used
  const route = useLocation().state as NewSessionRouteState | null;
  const asked = route?.cwd;

  const [data, setData] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const [profileId, setProfileId] = useState<string | null>(null);
  /** The folder the person chose; null while there is only the suggestion. */
  const [chosen, setChosen] = useState<string | null>(() => (asked !== undefined ? displayPath(asked, home) : null));
  const [suggested, setSuggested] = useState(() => remembered(LAST_LOCATION_KEY) ?? '');
  const [check, setCheck] = useState<LocationCheck>('checking');
  const [name, setName] = useState('');
  /** Starting from an agent folder: it is the working directory, and its saved launch is used unless another profile is picked here. */
  const [agentPath, setAgentPath] = useState<AbsPath | null>(null);
  /** The profile was picked by hand after the agent: use it instead of the agent's saved launch. */
  const [profileChosen, setProfileChosen] = useState(false);
  const [projectOpen, setProjectOpen] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  useEffect(() => {
    const aborter = new AbortController();
    setLoadError(null);
    Promise.all([listProfiles(aborter.signal), listLocations(aborter.signal), getSettings(aborter.signal)])
      .then(([profiles, locations, settings]) => {
        setData({ profiles: [...profiles].sort((a, b) => a.sort - b.sort), locations, settings });
        // start from what was used last time, where that still exists; opened for an account, from what can run in it
        const fitting = route?.account === undefined ? profiles : profiles.filter((p) => accountCliOf(p.command, p.agent) === 'claude');
        const last = remembered(LAST_PROFILE_KEY);
        setProfileId((prev) => prev ?? fitting.find((p) => p.id === last)?.id ?? fitting[0]?.id ?? profiles[0]?.id ?? null);
        setSuggested((prev) => prev || (locations.find((l) => l.exists)?.display ?? '~/'));
      })
      .catch((err: unknown) => {
        if (!aborter.signal.aborted) setLoadError(errorText(err));
      });
    return () => aborter.abort();
  }, [attempt]);

  const onCheck = useCallback((c: LocationCheck) => setCheck(c), []);

  async function forget(loc: Location) {
    try {
      await forgetLocation(loc.id);
      setData((d) => (d ? { ...d, locations: d.locations.filter((l) => l.id !== loc.id) } : d));
    } catch (err) {
      setLaunchError('Could not forget ' + loc.display + ' — ' + errorText(err));
    }
  }

  const profile = data?.profiles.find((p) => p.id === profileId);
  const shell = opensShell(profile);
  const location = folderInBox(chosen, shell, suggested);
  const cwd = withoutTrailingSlash(location) || (shell ? HOME : '');
  const fromAgent = agentPath !== null ? agents.find((a) => a.path === agentPath) : undefined;
  /** The agent has a launch of its own and no other profile was picked: nothing but the folder needs sending. */
  const agentsOwnLaunch = fromAgent !== undefined && hasLaunch(fromAgent) && !profileChosen;
  // A plain session can start in a new worktree of the folder's repository; an agent keeps its
  // own folder and may be given a project to work on instead (with the same choice).
  const worktree = useWorktreeChoice(!fromAgent && cwd !== '' && check === 'exists' ? cwd : null, profile?.name ?? '');
  const project = useProjectChoice(fromAgent);
  const extrasReady = fromAgent ? project.ready : worktree.problem === null;
  /** The command this start runs, when known: the agent's own, or the chosen profile's. */
  const ownCommand = fromAgent !== undefined && agentsOwnLaunch && fromAgent.profileId === null;
  const command = ownCommand ? fromAgent.command : (profile?.command ?? null);
  const account = useAccountChoice(command, ownCommand ? 'custom' : (profile?.agent ?? 'custom'), [fromAgent?.account, ownCommand ? null : profile?.account], { asked: route?.account, own: !fromAgent });
  // A command that names {project} needs one, and only an agent's run has a project: said in
  // place, rather than left for the server to refuse.
  const projectMissing = command !== null && usesProjectPlaceholder(command) && (!fromAgent || project.input.project === undefined);
  const canLaunch = data !== null && !launching && extrasReady && !projectMissing && (agentsOwnLaunch || (profileId !== null && cwd !== '' && check !== 'missing'));
  // The other way round: a project was given and the command does not hand it to the agent — a profile of the same kind that does is offered.
  const better = fromAgent && data && command !== null ? projectProfileFor(command, ownCommand ? fromAgent.kind : (profile?.agent ?? fromAgent.kind), data.profiles) : null;
  // A refusal is about what was asked for: it goes when that is changed, instead of standing beside
  // LAUNCH while the person has already put it right.
  useEffect(() => setLaunchError(null), [profileId, location, agentPath, name, account.account, worktree.on, worktree.branch, worktree.base, project.value, project.worktree.on, project.worktree.branch, project.worktree.base]);
  // the project is needed: its row opens by itself
  useEffect(() => {
    if (fromAgent && projectMissing) setProjectOpen(true);
  }, [fromAgent, projectMissing]);

  // Opened for one folder: that folder's box is what the person came for, wherever it sits in the sheet.
  const locationStep = useRef<HTMLFieldSetElement>(null);
  const loaded = data !== null;
  useEffect(() => {
    if (loaded && asked !== undefined) locationStep.current?.scrollIntoView({ block: 'center' });
  }, [loaded, asked]);

  /** The tiles fill in the agent's folder and saved profile, so the form shows what will run. */
  function pickAgent(agent: AgentSummary) {
    setAgentPath(agent.path);
    setProfileChosen(false);
    if (agent.profileId) setProfileId(agent.profileId);
    setChosen(agent.display);
  }
  // another profile for this agent is fine; another folder is no longer this agent
  function chooseProfile(id: string) {
    setProfileId(id);
    setProfileChosen(true);
    // an emptied box is no choice; a new worktree asked for in the suggested folder is one
    if (location.trim() === '') setChosen(null);
    else if (worktree.input) setChosen(location);
  }
  function changeLocation(value: string) {
    setChosen(value);
    setAgentPath(null);
  }

  async function start() {
    const common = { name: name.trim() || undefined, account: account.account, ...estimateTerminalSize() };
    if (!fromAgent) return createSession({ profileId: profileId ?? undefined, cwd, worktree: worktree.input, ...common });
    if (agentsOwnLaunch) return createSession({ agentPath: fromAgent.path, ...project.input, ...common });
    // an agent without a saved launch: the profile picked here is remembered for it (asked once);
    // one that has a launch is started with the other profile this time only
    if (!hasLaunch(fromAgent)) {
      return startAgentSession({ path: fromAgent.path, profileId: profileId ?? undefined, ...project.input, ...common });
    }
    return createSession({ agentPath: fromAgent.path, profileId: profileId ?? undefined, ...project.input, ...common });
  }

  async function launch(event: FormEvent) {
    event.preventDefault();
    if (!canLaunch) return;
    setLaunching(true);
    setLaunchError(null);
    try {
      const session = await start();
      if (!fromAgent) {
        remember(LAST_PROFILE_KEY, profileId ?? '');
        if (!shell || chosen?.trim()) remember(LAST_LOCATION_KEY, cwd); // home by default says nothing about where the next agent works
        account.remember();
      } else if (!hasLaunch(fromAgent) || project.input.project !== undefined) {
        void refreshAgents(); // the server remembered the launch, or the project, for this agent
      }
      upsert(session);
      navigate('/sessions/' + session.id, { replace: true });
    } catch (err) {
      setLaunchError(errorText(err));
      setLaunching(false);
      // most refusals are about the new worktree's branch: its row opens and comes into view
      if (!fromAgent && worktree.input) worktree.reveal();
      if (fromAgent && project.worktree.input) {
        setProjectOpen(true);
        project.worktree.reveal();
      }
    }
  }

  return (
    <Modal
      title="New session"
      jp="新規セッション"
      onClose={onClose}
      footer={
        <>
          {/* beside LAUNCH, where the eye is when it is pressed: never below the fold of a long sheet */}
          {launchError && (
            <p className="newsess__error" role="alert">
              {launchError}
            </p>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={!canLaunch} className="newsess__launch">
            {launching ? 'Launching…' : 'Launch'}
          </Button>
        </>
      }
    >
      {loadError && (
        <div className="newsess__error" role="alert">
          <p>Could not load profiles and locations — {loadError}</p>
          <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </div>
      )}
      {!data && !loadError && <p className="dim cursor">loading</p>}

      {data && (
        <form id={formId} className="newsess" onSubmit={(e) => void launch(e)}>
          {data.settings.fakeAgents && (
            <p className="newsess__fake">
              <strong>{words('STAND-IN AGENTS')}</strong>
              <span>Fake agents are on: claude, codex and opencode start TDZ's offline stand-ins. Switch it off under System.</span>
            </p>
          )}

          {agents.length > 0 && (
            <fieldset className="newsess__step">
              <legend className="section-title">
                <span>From an agent</span>
                <span className="jp">エージェントから</span>
              </legend>
              <AgentPicker roots={roots} agents={agents} selected={agentPath} onPick={pickAgent} />
              {fromAgent && (
                <p className="dim">
                  Starts in {fromAgent.display}
                  {agentsOwnLaunch ? (fromAgent.profileId ? ' with its saved profile.' : ' with its own command: $ ' + fromAgent.command) : hasLaunch(fromAgent) ? ' with the profile picked below, this time only.' : ' with the profile picked below; TDZ remembers it for ' + fromAgent.name + '.'} Another folder below starts a plain session instead.
                </p>
              )}
              {fromAgent && (
                <Fold
                  open={projectOpen}
                  onToggle={() => setProjectOpen(!projectOpen)}
                  summary={'project · ' + (project.value.trim() || 'none')}
                  aside={project.value.trim() === '' ? (projectMissing ? 'needed' : 'optional') : project.worktree.input ? <span className="gitrow__chosen">new worktree · {project.worktree.input.branch}</span> : undefined}
                >
                  <ProjectField agent={fromAgent} choice={project} command={command} better={better && { profile: better, onUse: () => chooseProfile(better.id) }} />
                </Fold>
              )}
            </fieldset>
          )}

          <fieldset className="newsess__step">
            <legend className="section-title">
              <span>1 · Profile</span>
              <span className="jp">プロファイル</span>
            </legend>
            {/* an agent's own command is not one of the profiles: none is marked until one is picked */}
            <ProfileTiles profiles={data.profiles} selectedId={agentsOwnLaunch && fromAgent?.profileId === null ? null : profileId} onSelect={(p) => chooseProfile(p.id)} />
            {data.profiles.length === 0 && <p className="dim">No profiles. Add one under System.</p>}
            {account.fields && (
              <div className="newsess__account">
                <span className="field__label" aria-hidden="true">
                  Account
                </span>
                {account.fields}
              </div>
            )}
            {!fromAgent && projectMissing && profile && (
              <p className="newsess__needs" role="status">
                “{profile.name}” hands a project folder to the agent (<span className="mono">{'{project}'}</span> in its command), and a plain session has none. Pick an agent above and give it a project, or choose another profile.
              </p>
            )}
          </fieldset>

          <fieldset className="newsess__step" ref={locationStep}>
            <legend className="section-title">
              <span>2 · Location</span>
              <span className="jp">場所</span>
            </legend>
            {data.locations.length > 0 && (
              <ul className="recents" aria-label="Recent locations">
                {data.locations.map((loc) => (
                  <li key={loc.id} className={'recent' + (loc.display === cwd ? ' is-selected' : '') + (loc.exists ? '' : ' recent--missing')}>
                    <button
                      type="button"
                      className="recent__pick mono"
                      aria-pressed={loc.display === cwd}
                      aria-label={'Use ' + loc.display}
                      onClick={() => changeLocation(loc.display)}
                      disabled={!loc.exists}
                      title={loc.exists ? loc.path : 'This folder no longer exists'}
                    >
                      {loc.display}
                    </button>
                    <button type="button" className="recent__forget" onClick={() => void forget(loc)} aria-label={'Forget ' + loc.display} title="Forget this location (the folder is not touched)">
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <LocationField value={location} onChange={changeLocation} onCheck={onCheck} emptyHint={shell ? 'Left empty, the shell starts in the home folder' : undefined} />
            <WorktreeChoiceRow choice={worktree} cwd={cwd} purpose="session" />
          </fieldset>

          <fieldset className="newsess__step">
            <legend className="section-title">
              <span>3 · Name</span>
              <span className="jp">名前</span>
              <span className="tag tag--dim">optional</span>
            </legend>
            <TextField
              label="Session name"
              prefix=">"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              placeholder="made up for you if left empty"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
            />
          </fieldset>

        </form>
      )}
    </Modal>
  );
}
