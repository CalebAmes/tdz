import type { AgentKind } from '../../../shared/api.ts';
import { colorStyle } from '../lib/accounts.ts';
import { useMarkedAccount } from '../stores/accounts.ts';
import './AgentTag.css';

/**
 * The small coloured label saying which kind of agent a session or profile runs. With more than one account for its CLI, the
 * edge has the color of the one it runs in; the name is in the hint. It takes no room, so nothing moves.
 */
export function AgentTag({ agent, fake, account }: { agent: AgentKind; /** launched with the stand-in agents */ fake?: boolean; /** the account it runs in */ account?: string | null }) {
  const marked = useMarkedAccount(account);
  const hints = [marked && 'Account: ' + marked.name, fake && 'Stand-in agent (fake agents are on)'].filter(Boolean);
  return (
    <span className={'agent-tag agent-' + agent} title={hints.length > 0 ? hints.join('. ') : undefined}>
      {marked && (
        <span className="agent-tag__account" style={colorStyle(marked.color)}>
          <span className="sr-only">{marked.name} </span>
        </span>
      )}
      {agent}
      {fake && <span className="agent-tag__fake">sim</span>}
    </span>
  );
}
