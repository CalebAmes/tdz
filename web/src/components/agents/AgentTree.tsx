// One agent root on the Agents page: its folder, and below it the tree of agents TDZ found
// there — the root itself first, children indented. Each row opens the agent's page; START
// begins a session in that folder.
import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import type { AbsPath, AgentRoot, AgentSummary } from '../../../../shared/api.ts';
import { agentBadges, agentPagePath, baseName, hasLaunch } from '../../lib/agents.ts';
import { mcpBadge } from '../../lib/mcp.ts';
import type { RootTree, TreeRow } from '../../lib/agents.ts';
import { AgentTag } from '../AgentTag.tsx';
import { Button } from '../Button.tsx';
import { PathText } from './PathText.tsx';
import './AgentTree.css';

export type AgentTreeProps = {
  tree: RootTree;
  /** Position on the page, for the staggered entrance. */
  index?: number;
  onStart: (agent: AgentSummary) => void;
  /** The folder a start is under way for. */
  starting: AbsPath | null;
  onNewAgent: (root: AgentRoot) => void;
  onForget: (root: AgentRoot) => void;
  /** How many folders below a root TDZ looks (ContextSettings.scanDepth), once known. */
  scanDepth: number | null;
  /** Opens the context settings, where that depth is set. */
  onChangeDepth: () => void;
};

export function AgentTree({ tree, index = 0, onStart, starting, onNewAgent, onForget, scanDepth, onChangeDepth }: AgentTreeProps) {
  const { root, rows, hidden, live } = tree;
  return (
    <section className="atree rise" style={{ '--i': index } as CSSProperties} aria-label={'Agent root ' + root.label}>
      <header className="atree__head">
        <div className="atree__id">
          <span className="atree__stencil">Root</span>
          <h2 className="atree__label">{root.label}</h2>
          {live > 0 && <span className="tag accent-jade">{live} live</span>}
          {!root.exists && <span className="tag tag--amber">folder missing</span>}
        </div>
        <PathText path={root.display} className="atree__path" />
        <div className="atree__actions">
          <Button size="sm" onClick={() => onNewAgent(root)} disabled={!root.exists}>
            + New agent
          </Button>
          <Button size="sm" onClick={() => onForget(root)} title="Stop listing this folder. Nothing in it is deleted.">
            Forget
          </Button>
        </div>
      </header>
      {rows.length === 0 ? (
        <p className="atree__none dim">
          {!root.exists ? 'This folder is gone. Forget the root, or put the folder back.' : hidden > 0 ? 'Every agent here is hidden.' : 'Nothing here looks like an agent yet: no instructions and no skills, in this folder or below it.'}
        </p>
      ) : (
        <ul className="atree__rows">
          {rows.map((row) => (
            <AgentRow key={row.agent.path} row={row} onStart={onStart} starting={starting === row.agent.path} />
          ))}
        </ul>
      )}
      {/* agents deeper than this are not listed: say where the search stops, and where to change it */}
      {scanDepth !== null && root.exists && (
        <footer className="atree__foot mono">
          <span>
            looks {scanDepth} {scanDepth === 1 ? 'level' : 'levels'} deep
          </span>
          <button type="button" className="atree__change" onClick={onChangeDepth}>
            change
          </button>
        </footer>
      )}
    </section>
  );
}

function AgentRow({ row, onStart, starting }: { row: TreeRow; onStart: (agent: AgentSummary) => void; starting: boolean }) {
  const { agent, indent, via } = row;
  const isRoot = agent.depth === 0;
  const badges = agentBadges(agent);
  const mcp = mcpBadge(agent.mcpCount);
  return (
    <li className={'arow' + (agent.hidden ? ' is-hidden' : '') + (indent > 0 ? ' arow--child' : '')} style={{ '--agent-color': agent.color, '--indent': indent } as CSSProperties}>
      <span className="arow__bar" aria-hidden="true" />
      <div className="arow__body">
        <div className="arow__top">
          {/* the link is stretched over the whole row (AgentTree.css); the button and the path sit above it */}
          {/* folders on the way that are not agents themselves ("team/") are only spoken here: the path on the next line shows them */}
          <Link to={agentPagePath(agent.path)} className="arow__name" aria-label={'Agent ' + via + agent.name}>
            <span className="arow__name-text">{agent.name}</span>
          </Link>
          {isRoot && <span className="tag arow__root">root</span>}
          {hasLaunch(agent) ? <AgentTag agent={agent.kind} /> : <span className="tag tag--dim" title="START asks how to launch it, once">launch not set</span>}
          {agent.liveSessions > 0 && <span className="tag accent-jade">{agent.liveSessions} live</span>}
          {agent.hidden && <span className="tag tag--dim">hidden</span>}
        </div>
        <div className="arow__facts mono">
          {!isRoot && <PathText path={agent.relPath + '/'} className="arow__rel" />}
          {badges.map((b) => (
            <span key={b} className="arow__badge">
              {b}
            </span>
          ))}
          {badges.length === 0 && <span className="arow__badge arow__badge--none">no context of its own</span>}
          {/* usually started on a project: START asks first (the folder, and whether in a new worktree) */}
          {agent.project && (
            <span className="arow__badge arow__badge--project" title={'Usually works on ' + agent.project + ' — START asks first'}>
              on {baseName(agent.project)}
            </span>
          )}
          {mcp && (
            <span className="arow__badge arow__badge--mcp" title="MCP servers its CLI would connect a session started here to (see the agent's page)">
              {mcp}
            </span>
          )}
        </div>
        {agent.note && <p className="arow__note">{agent.note}</p>}
      </div>
      <Button size="sm" variant="primary" className="arow__start" onClick={() => onStart(agent)} busy={starting} aria-label={'Start a session from ' + agent.name}>
        ▶ Start
      </Button>
    </li>
  );
}
