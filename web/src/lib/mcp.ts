// The MCP servers an agent folder is given (AgentDetail.mcp), arranged for reading: one group
// per CLI, the agent's own CLI first. The server sends them per CLI in that CLI's own order of
// precedence, so within a group the first entry with a name is the one the CLI uses and a later
// one with the same name is overridden. Entries named "(unreadable)" are not servers: they say
// that a configuration file could not be read, and why.
import type { CliName, McpServer } from '../../../shared/api.ts';

/** The DOM id of the MCP panel on an agent's page, so the cascade's trail can jump to it. */
export const MCP_PANEL_ID = 'mcp-servers';

/** The name the server gives an entry that stands for a file it could not read. */
export const UNREADABLE = '(unreadable)';

const CLI_ORDER: readonly CliName[] = ['claude', 'codex', 'opencode'];

export type McpEntry = {
  server: McpServer;
  /** A nearer definition with the same name wins: the CLI does not use this one. */
  overridden: boolean;
};

export type McpGroup = {
  cli: CliName;
  /** The CLI this agent is started with. */
  own: boolean;
  servers: McpEntry[];
  /** Configuration files of this CLI that could not be read: what is listed may not be all. */
  problems: McpServer[];
};

/**
 * Groups the list by CLI. With the agent's own CLI known it comes first (even when it is given
 * nothing: that is worth saying) and the others follow only if they have something; with no CLI
 * known (a shell, a custom command, no launch chosen) every CLI that has something is listed.
 */
export function groupMcp(servers: readonly McpServer[], ownCli: CliName | null): McpGroup[] {
  const order = ownCli ? [ownCli, ...CLI_ORDER.filter((cli) => cli !== ownCli)] : CLI_ORDER;
  const groups: McpGroup[] = [];
  for (const cli of order) {
    const mine = servers.filter((s) => s.cli === cli);
    const seen = new Set<string>();
    const entries: McpEntry[] = [];
    for (const server of mine) {
      if (server.name === UNREADABLE) continue;
      entries.push({ server, overridden: seen.has(server.name) });
      seen.add(server.name);
    }
    const problems = mine.filter((s) => s.name === UNREADABLE);
    if (cli === ownCli || entries.length > 0 || problems.length > 0) groups.push({ cli, own: cli === ownCli, servers: entries, problems });
  }
  return groups;
}

/** Servers a session would really use from a group: enabled, and not overridden by a nearer one. */
export const activeCount = (group: McpGroup) => group.servers.filter((e) => e.server.enabled && !e.overridden).length;

const TRANSPORT: Record<McpServer['transport'], string> = { stdio: 'STDIO', http: 'HTTP', sse: 'SSE', unknown: '?' };
/** The tag for how a server is reached. */
export const transportTag = (transport: McpServer['transport']) => TRANSPORT[transport];

/** The badge on an agent's row: "2 MCP"; null for none. */
export const mcpBadge = (count: number) => (count > 0 ? count + ' MCP' : null);
