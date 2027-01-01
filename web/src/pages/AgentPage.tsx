import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useWords } from '../hooks/useTheme.ts';
import { usePageTitle } from '../hooks/usePageTitle.ts';
import { useVisiblePoll } from '../hooks/useVisiblePoll.ts';
import type { AgentDetail, AgentMetaInput, ContextSettings } from '../../../shared/api.ts';
import { ApiError, errorText, getAgentDetail, getContextSettings, patchAgentMeta } from '../api.ts';
import { hasLaunch } from '../lib/agents.ts';
import { displayPath, sortSessions } from '../lib/sessionState.ts';
import { useAgents } from '../stores/agents.tsx';
import { useSessions } from '../stores/sessions.tsx';
import { Button } from '../components/Button.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { characterOf } from '../components/characters.ts';
import { Panel } from '../components/Panel.tsx';
import { SessionCard } from '../components/SessionCard.tsx';
import { useToast } from '../components/Toaster.tsx';
import { AgentHeader } from '../components/agents/AgentHeader.tsx';
import { Cascade } from '../components/agents/Cascade.tsx';
import { LaunchPicker } from '../components/agents/LaunchPicker.tsx';
import { McpPanel } from '../components/agents/McpPanel.tsx';
import { useStartAgent } from '../components/agents/useStartAgent.tsx';
import './AgentPage.css';

/** How often the cascade is read again while the page is on screen: an agent may be writing a skill right now. */
const POLL_MS = 5000;

/** Why the folder could not be read: the server refused it (not a folder it looks after), or it did not answer at all. */
type Failure = { text: string; refused: boolean };

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * /agents/view?path=<absolute folder>: one agent folder — START SESSION, TDZ's notes about it,
 * the cascade of context it gets, and the sessions started from it. The folder is named by its
 * path in the query string, so the address survives a reload whatever the folder is called.
 */
export function AgentPage() {
  const words = useWords();
  const [params] = useSearchParams();
  const path = params.get('path');
  const notify = useToast();
  const { putAgent, refresh } = useAgents();
  const { sessions, loaded: sessionsLoaded, home } = useSessions();
  const { start, startWith, starting, dialog: startDialog } = useStartAgent();
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [settings, setSettings] = useState<ContextSettings | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  // Counts the changes made from this page. An answer to a question asked before the latest one is
  // older than what is on screen (a poll that crossed a save) and is dropped.
  const epoch = useRef(0);
  const [choosingLaunch, setChoosingLaunch] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!path) return;
      const asked = epoch.current;
      try {
        const [d, s] = await Promise.all([getAgentDetail(path, signal), getContextSettings(signal)]);
        if (signal?.aborted || asked !== epoch.current) return;
        // the same answer as before keeps the same objects: nothing is redrawn, nothing flickers
        setDetail((prev) => (sameJson(prev, d) ? prev : d));
        setSettings((prev) => (sameJson(prev, s) ? prev : s));
        setFailure(null);
      } catch (err) {
        if (signal?.aborted) return;
        setFailure({ text: errorText(err), refused: err instanceof ApiError && (err.status === 400 || err.status === 404) });
      }
    },
    [path],
  );

  useEffect(() => {
    const aborter = new AbortController();
    setDetail(null);
    setFailure(null);
    void load(aborter.signal);
    return () => aborter.abort();
  }, [load]);

  // What changed on disk meanwhile (and, after an outage, the first answer again): asked every few
  // seconds while the page is visible. Open cards, peeks and the scroll position stay as they are.
  useVisiblePoll(() => void load(), POLL_MS);

  /** After a change made here: this page's cascade, and the list the other pages draw from. */
  const reload = useCallback(async () => {
    epoch.current++;
    await Promise.all([load(), refresh()]);
  }, [load, refresh]);

  usePageTitle(detail?.name ?? null);

  const mine = useMemo(() => sortSessions(sessions.filter((s) => s.agentPath === path)), [sessions, path]);

  if (!path || !path.startsWith('/')) return <Navigate to="/agents" replace />;

  if (!detail || !settings) {
    const shown = displayPath(path, home);
    return (
      <div className="apage__wait">
        <Link to="/agents" className="apage__back">
          ← Agents
        </Link>
        {failure === null ? (
          <div className="apage__skeleton skeleton" role="status" aria-label="Reading the cascade" />
        ) : failure.refused ? (
          <div role="alert" className="apage__failed">
            <EmptyState title="Not a folder TDZ looks after" state="waiting">
              <span className="mono">{shown}</span> — {failure.text}. TDZ shows folders at or below a registered root; if this one was moved, or its root forgotten, find it again from the Agents page.
            </EmptyState>
          </div>
        ) : (
          <div role="alert" className="apage__failed">
            <EmptyState
              title="No signal"
              jp="信号なし"
              state="waiting"
              action={
                <Button size="sm" onClick={() => void load()}>
                  Try again
                </Button>
              }
            >
              <span className="mono">{shown}</span> could not be read — {failure.text}. Trying again by itself.
            </EmptyState>
          </div>
        )}
      </div>
    );
  }

  // the session list is live (websocket); the scan's count only stands in until the list has arrived
  const live = sessionsLoaded ? mine.filter((s) => s.status === 'running' || s.status === 'starting').length : detail.liveSessions;

  async function saveMeta(patch: Omit<AgentMetaInput, 'path'>) {
    if (!detail) return;
    epoch.current++;
    try {
      const summary = await patchAgentMeta({ path: detail.path, ...patch });
      epoch.current++; // an answer asked for while this was being saved is already out of date
      setDetail((d) => (d ? { ...d, ...summary } : d));
      putAgent(summary);
      // a hidden agent, or one that just became listed, changes the tree itself
      if (patch.hidden !== undefined) void refresh();
    } catch (err) {
      notify('Could not save — ' + errorText(err));
    }
  }

  return (
    <div className="apage" style={{ '--agent-color': detail.color } as CSSProperties}>
      <AgentHeader agent={detail} live={live} onStart={() => start(detail)} onStartWith={() => startWith(detail)} starting={starting === detail.path} onChooseLaunch={() => setChoosingLaunch(true)} onMeta={(patch) => void saveMeta(patch)} />
      {failure && (
        <p className="apage__stale" role="alert">
          not refreshed — {failure.text}
        </p>
      )}

      <Cascade agent={detail} settings={settings} onChanged={reload} />

      <McpPanel agent={detail} />

      <Panel title="Sessions" jp="セッション" accent="jade">
        {mine.length === 0 ? (
          <EmptyState size="slim" title="No sessions yet" character={hasLaunch(detail) ? characterOf(detail.kind) : undefined}>
            {`${words('START SESSION')} opens a terminal in this folder; it shows up here while it runs and after.`}
          </EmptyState>
        ) : (
          <div className="apage__sessions">
            {mine.map((s, i) => (
              <SessionCard key={s.id} session={s} index={i} />
            ))}
          </div>
        )}
      </Panel>

      {startDialog}
      {choosingLaunch && (
        <LaunchPicker
          agent={detail}
          onClose={() => setChoosingLaunch(false)}
          onPick={async (launch, account) => {
            // a profile replaces a command of its own and the other way round
            epoch.current++;
            const summary = await patchAgentMeta({ path: detail.path, profileId: 'profileId' in launch ? launch.profileId : null, command: 'command' in launch ? launch.command : null, account });
            epoch.current++;
            setDetail((d) => (d ? { ...d, ...summary } : d));
            putAgent(summary);
            setChoosingLaunch(false);
          }}
        />
      )}
    </div>
  );
}
