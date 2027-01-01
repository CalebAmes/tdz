// MCP SERVERS: what a session started in this agent's folder would be connected to, read by the
// server from the CLIs' own configuration (AgentDetail.mcp). Shown, never changed: the files are
// named but are not links, and no secret reaches the browser — only the names of the environment
// variables and headers a server is given.
import type { AgentDetail, McpServer } from '../../../../shared/api.ts';
import { accountsOf } from '../../lib/accounts.ts';
import { cliOfKind, hasLaunch } from '../../lib/agents.ts';
import { MCP_PANEL_ID, activeCount, groupMcp, transportTag } from '../../lib/mcp.ts';
import type { McpEntry, McpGroup } from '../../lib/mcp.ts';
import { useAccounts } from '../../stores/accounts.ts';
import './McpPanel.css';

function ServerRow({ entry }: { entry: McpEntry }) {
  const { server, overridden } = entry;
  const off = !server.enabled || overridden;
  return (
    <li className={'mcps' + (off ? ' is-off' : '')}>
      <div className="mcps__top">
        <span className="mcps__name mono">{server.name}</span>
        <span className="tag mcps__transport" title={'Reached over ' + server.transport}>
          {transportTag(server.transport)}
        </span>
        {!server.enabled && <span className="mcps__mark">disabled</span>}
        {overridden && (
          <span className="mcps__mark" title="The same name is defined nearer to the agent; the CLI uses that one">
            overridden
          </span>
        )}
      </div>
      {server.summary && <code className="mcps__summary mono">{server.summary}</code>}
      {server.secretNames.length > 0 && (
        <div className="mcps__given" title="The names of the environment variables and headers it is given. Their values never leave the server.">
          <span className="mcps__given-label">given:</span>
          {server.secretNames.map((name) => (
            <span key={name} className="mcps__chip mono">
              {name}
            </span>
          ))}
        </div>
      )}
      <div className="mcps__from">
        <span className={'mcps__scope mcps__scope--' + server.scope}>{server.scope}</span>
        {/* plain text, in full: the file is named, not opened */}
        <span className="mcps__file mono">{server.sourceDisplay}</span>
      </div>
    </li>
  );
}

/** A configuration file that could not be read: said where its servers would be, with the reason. */
function Problem({ problem }: { problem: McpServer }) {
  return (
    <li className="mcps mcps--problem">
      <span className="clevel__warn">unreadable</span>
      {/* the server's sentence names the file ("~/agents/.mcp.json is not valid JSON (line 3)") */}
      <span className="mcps__reason">{problem.summary || problem.sourceDisplay + ' could not be read'} — what it defines is not listed.</span>
    </li>
  );
}

function Group({ group, muted }: { group: McpGroup; /** drawn back: the agent starts with another CLI */ muted: boolean }) {
  const active = activeCount(group);
  return (
    <article className={'mcpg agent-' + group.cli + (group.own ? ' mcpg--own' : '') + (muted ? ' is-muted' : '')} aria-label={'MCP servers for ' + group.cli}>
      <header className="mcpg__head">
        <h3 className="mcpg__cli">{group.cli}</h3>
        {group.own && <span className="mcpg__remark">this agent's CLI</span>}
        <span className="mcpg__count mono">{active === 1 ? '1 server' : active + ' servers'}</span>
      </header>
      {group.servers.length === 0 && group.problems.length === 0 ? (
        <p className="mcpg__none dim">None configured for {group.cli} here.</p>
      ) : (
        <ul className="mcpg__list">
          {/* first: with a file unread, the list under it is not the whole truth */}
          {group.problems.map((problem) => (
            <Problem key={problem.source} problem={problem} />
          ))}
          {group.servers.map((entry) => (
            <ServerRow key={entry.server.source + ' ' + entry.server.name} entry={entry} />
          ))}
        </ul>
      )}
    </article>
  );
}

export function McpPanel({ agent }: { agent: AgentDetail }) {
  const ownCli = hasLaunch(agent) ? cliOfKind(agent.kind) : null;
  const groups = groupMcp(agent.mcp, ownCli);
  const [first, added] = accountsOf(useAccounts(), 'claude');
  const [own, others] = [groups.filter((g) => g.own), groups.filter((g) => !g.own)];
  return (
    <section className="mcp" id={MCP_PANEL_ID} aria-label="MCP servers">
      <h2 className="section-title">
        <span>MCP servers</span>
        <span className="jp">接続先</span>
      </h2>
      <p className="mcp__lead dim">
        The MCP servers a session started in <strong>{agent.name}</strong> would get, by CLI{ownCli ? ' — ' + ownCli + ' first, because that is what this agent starts with' : ''}.
      </p>
      <p className="mcp__quiet mono">read from the CLIs' own configuration — TDZ shows it, it does not change it{added && '. Those of ' + first!.name + ' are shown: servers you add yourself belong to one account'}</p>
      {agent.mcp.length === 0 ? (
        <p className="mcp__none">No MCP servers configured for this folder.</p>
      ) : (
        <>
          {own.map((group) => (
            <Group key={group.cli} group={group} muted={false} />
          ))}
          {others.length > 0 && (
            <div className="mcp__others">
              {/* with no CLI of its own known (a shell, a command, no launch chosen) none is the odd one out */}
              {others.map((group) => (
                <Group key={group.cli} group={group} muted={ownCli !== null} />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
