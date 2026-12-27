import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import type { AbsPath } from '../../../../shared/api.ts';
import { agentPagePath } from '../../lib/agents.ts';
import { useAgentAt } from '../../stores/agents.tsx';
import './AgentName.css';

export type AgentNameProps = {
  /** The agent's folder (Session.agentPath, KbSource.owner). */
  path: AbsPath;
  /** The name to show (Session.agentName); the folder's name as the server gave it. */
  name: string;
  /** Render as a link to the agent's page. Off inside another link, and for samples. */
  link?: boolean;
  className?: string;
};

/**
 * The agent a session was started from (or a knowledge base belongs to): its name, small, in its
 * colour, linking to its page. Until the agents have loaded, or when the folder is no longer an
 * agent, the name is shown in grey — the page still opens, it is any folder below a root.
 *
 * The name is a folder name the person chose and can be any length: it is cut with an ellipsis
 * (the full path is in the tooltip) and never widens what it sits in.
 */
export function AgentName({ path, name, link = true, className }: AgentNameProps) {
  const agent = useAgentAt(path);
  const style = agent ? ({ '--agent-color': agent.color } as CSSProperties) : undefined;
  const cls = ['agent-name', agent ? '' : 'agent-name--unknown', className ?? ''].filter(Boolean).join(' ');
  const title = 'Agent folder ' + (agent?.display ?? path);
  if (!link) {
    return (
      <span className={cls} style={style} title={title}>
        <span className="agent-name__text">{name}</span>
      </span>
    );
  }
  return (
    <Link to={agentPagePath(path)} className={cls} style={style} title={title}>
      <span className="agent-name__text">{name}</span>
    </Link>
  );
}
