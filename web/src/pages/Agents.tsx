import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AgentRoot } from '../../../shared/api.ts';
import { errorText, forgetAgentRoot, getContextSettings } from '../api.ts';
import { useVisiblePoll } from '../hooks/useVisiblePoll.ts';
import { agentPagePath, buildAgentTrees } from '../lib/agents.ts';
import { useAgents } from '../stores/agents.tsx';
import { Button } from '../components/Button.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { PageHead } from '../components/PageHead.tsx';
import { useToast } from '../components/Toaster.tsx';
import { AddRootDialog } from '../components/agents/AddRootDialog.tsx';
import { AgentTree } from '../components/agents/AgentTree.tsx';
import { ContextSettingsPanel } from '../components/agents/ContextSettingsPanel.tsx';
import { LegacyNotice } from '../components/agents/LegacyNotice.tsx';
import { NewAgentDialog } from '../components/agents/NewAgentDialog.tsx';
import { useStartAgent } from '../components/agents/useStartAgent.tsx';
import './Agents.css';

const SHOW_HIDDEN_KEY = 'tdz.agents.showHidden';
/** How often the folders are read again while the page is on screen: an agent may be writing a skill right now. */
const POLL_MS = 5000;

/**
 * /agents: the folders the person pointed TDZ at, each with the tree of agents found in it.
 * Nothing here belongs to TDZ: the page lists what is on disk, and every change it offers is
 * made to the person's own files, where they are.
 */
export function Agents() {
  const { roots, agents, loaded, error, loading, refresh } = useAgents();
  const navigate = useNavigate();
  const notify = useToast();
  const { start, starting, dialog: launchDialog } = useStartAgent();
  const [addingRoot, setAddingRoot] = useState(false);
  const [newAgentIn, setNewAgentIn] = useState<AgentRoot | null>(null);
  const [forgetting, setForgetting] = useState<AgentRoot | null>(null);
  const [showHidden, setShowHidden] = useState(() => {
    try {
      return localStorage.getItem(SHOW_HIDDEN_KEY) === '1';
    } catch {
      return false; // storage can be blocked
    }
  });

  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsBox = useRef<HTMLDivElement>(null);
  /** ContextSettings.scanDepth, for the line under each tree; null until read (the line is then left out). */
  const [scanDepth, setScanDepth] = useState<number | null>(null);

  // what the person, another device or an agent changed on disk: on arrival, then every few
  // seconds while the page is visible (the store keeps its arrays when nothing changed, so a
  // quiet poll redraws nothing; open dialogs, the scroll position and the toggles are untouched)
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useVisiblePoll(() => void refresh(), POLL_MS);

  useEffect(() => {
    if (!loaded) return;
    const aborter = new AbortController();
    getContextSettings(aborter.signal)
      .then((s) => setScanDepth(s.scanDepth))
      .catch(() => {
        // the trees are drawn without the line
      });
    return () => aborter.abort();
  }, [loaded]);

  const trees = useMemo(() => buildAgentTrees(roots, agents, showHidden), [roots, agents, showHidden]);
  const hiddenCount = agents.filter((a) => a.hidden).length;

  function toggleHidden() {
    const next = !showHidden;
    setShowHidden(next);
    try {
      localStorage.setItem(SHOW_HIDDEN_KEY, next ? '1' : '0');
    } catch {
      // not remembered; the toggle itself works
    }
  }

  /** From a tree's "change": the settings open and come into view (they sit below every tree). */
  function openSettings() {
    setSettingsOpen(true);
    // after the panel has unfolded
    window.setTimeout(() => settingsBox.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 0);
  }

  async function forget(root: AgentRoot) {
    setForgetting(null);
    try {
      await forgetAgentRoot(root.id);
      notify(root.display + ' is no longer listed. Nothing in it was touched.', 'info');
    } catch (err) {
      notify('Could not forget ' + root.display + ' — ' + errorText(err));
    }
    await refresh();
  }

  return (
    <>
      <PageHead title="Agents" jp="エージェント" no="TDZ-03" />
      <LegacyNotice onRestored={() => void refresh()} />

      {!loaded && error && (
        <div role="alert">
          <EmptyState
            title="No signal"
            jp="信号なし"
            state="waiting"
            action={
              <Button size="sm" onClick={() => void refresh()} busy={loading}>
                Try again
              </Button>
            }
          >
            The agents could not be read — {error}
          </EmptyState>
        </div>
      )}
      {!loaded && !error && <div className="agents__skeleton skeleton" role="status" aria-label="Reading your folders" />}

      {loaded && roots.length === 0 && (
        <section className="agents__empty">
          <EmptyState
            title="No agent folders yet"
            jp="フォルダなし"
            action={
              <Button variant="primary" onClick={() => setAddingRoot(true)}>
                + Add root
              </Button>
            }
          >
            Point TDZ at the folder where you keep your agents — it only reads what is there.
          </EmptyState>
          <ul className="agents__example mono" aria-label="An example layout">
            <li>
              <span className="agents__example-path">~/agents/</span>
              <span>AGENTS.md, CLAUDE.md → AGENTS.md, skills/ — the root: context every agent below gets</span>
            </li>
            <li>
              <span className="agents__example-path">~/agents/neon/</span>
              <span>its own AGENTS.md and skills/ — an agent: its context on top of the root's</span>
            </li>
            <li>
              <span className="agents__example-path">~/agents/team/sake/</span>
              <span>CLAUDE.md — agents can sit deeper; TDZ shows the whole cascade and starts sessions there</span>
            </li>
          </ul>
        </section>
      )}

      {loaded && roots.length > 0 && (
        <div className="agents">
          <div className="agents__bar">
            <p className="agents__count mono" role={error ? 'alert' : undefined}>
              {error ? (
                <span className="agents__stale">not refreshed — {error}</span>
              ) : (
                <>
                  {agents.length} {agents.length === 1 ? 'agent' : 'agents'} in {roots.length} {roots.length === 1 ? 'root' : 'roots'}
                </>
              )}
            </p>
            {hiddenCount > 0 && (
              <Button size="sm" pressed={showHidden} onClick={toggleHidden}>
                {showHidden ? 'Hide hidden' : 'Show hidden (' + hiddenCount + ')'}
              </Button>
            )}
            <Button variant="primary" onClick={() => setAddingRoot(true)}>
              + Add root
            </Button>
          </div>
          {trees.map((tree, i) => (
            <AgentTree key={tree.root.id} tree={tree} index={i} onStart={start} starting={starting} onNewAgent={setNewAgentIn} onForget={setForgetting} scanDepth={scanDepth} onChangeDepth={openSettings} />
          ))}
        </div>
      )}

      {loaded && (
        <div ref={settingsBox}>
          <ContextSettingsPanel
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            onSaved={(saved) => {
              setScanDepth(saved.scanDepth);
              void refresh();
            }}
          />
        </div>
      )}

      {launchDialog}
      {addingRoot && (
        <AddRootDialog
          onClose={() => setAddingRoot(false)}
          onAdded={() => {
            setAddingRoot(false);
            void refresh();
          }}
        />
      )}
      {newAgentIn && (
        <NewAgentDialog
          root={newAgentIn}
          existing={agents.filter((a) => a.rootId === newAgentIn.id)}
          onClose={() => setNewAgentIn(null)}
          onCreated={(agent) => {
            setNewAgentIn(null);
            void refresh();
            navigate(agentPagePath(agent.path));
          }}
        />
      )}
      {forgetting && (
        <ConfirmDialog title="Forget root" confirmLabel="Forget" onCancel={() => setForgetting(null)} onConfirm={() => void forget(forgetting)}>
          <p>
            Stop listing <strong className="mono">{forgetting.display}</strong>? TDZ keeps its own notes about the agents in it (how to launch them, notes, colors, hidden); they return if you add the folder again.
          </p>
          <p>
            <strong>Nothing is deleted:</strong> the folder and every file in it stay exactly as they are. You can add it again at any time.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}
