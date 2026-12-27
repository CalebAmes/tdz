import type { AgentKind } from '../../../shared/api.ts';
import './AgentTag.css';

/** The small coloured label saying which kind of agent a session or profile runs. */
export function AgentTag({ agent, fake }: { agent: AgentKind; /** launched with the stand-in agents */ fake?: boolean }) {
  return (
    <span className={'agent-tag agent-' + agent} title={fake ? 'Stand-in agent (fake agents are on)' : undefined}>
      {agent}
      {fake && <span className="agent-tag__fake">sim</span>}
    </span>
  );
}
