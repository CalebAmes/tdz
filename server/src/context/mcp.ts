// Which MCP servers would a session started in a folder be given? Read from the CLIs' own
// configuration, to SHOW it — TDZ never changes these files and never hands them out.
//
// Several of these files hold credentials (~/.claude.json holds login tokens next to its MCP
// servers). So: a file is parsed here and only the MCP tables are looked at; of a server only its
// name, its transport, its command line or URL with everything masked that is not clearly harmless
// (mcp-redact.ts), and the NAMES of the environment variables and headers it is given ever leave
// this module — or are kept in memory. Parser messages are never passed on either: they quote the
// text around a mistake.
//
// These files are also somebody else's, and may be anything: every parser is guarded, every file
// has a size it may not exceed, and one odd file costs that file's entry, never a listing.
import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import type { ParseError } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import type { AgentKind, CliName, McpServer } from "../../../shared/api.ts";
import { realPathOf } from "../disk.ts";
import { displayPath } from "../paths.ts";
import { CLAUDE_JSON_MAX_BYTES, codexConfigFile, CONFIG_MAX_BYTES, readConfigText } from "./config-files.ts";
import { commandLine, cut, safeCommand, safeName, safeUrl } from "./mcp-redact.ts";

// ---- Where each CLI keeps its MCP servers --------------------------------------------------------
// Best knowledge of the real CLIs; this table (and the three describe… functions below, which know
// the shape of one server's entry) is the place to correct it.
//
//   claude    project  <folder and each folder above it, up to the repository root>/.mcp.json → mcpServers
//             user     ~/.claude.json → mcpServers
//             local    ~/.claude.json → projects["<folder>"].mcpServers, for the folder and each folder above it
//                      (also there: disabledMcpjsonServers / disabledMcpServers, lists of names switched off for that folder)
//   codex     user     $CODEX_HOME/config.toml (~/.codex/config.toml) → [mcp_servers.<name>]
//   opencode  project  opencode.jsonc / opencode.json in the folder and each folder above it → mcp
//             user     ~/.config/opencode/opencode.jsonc / opencode.json → mcp
const CLAUDE_PROJECT_FILE = ".mcp.json";
const claudeUserFile = (home: string) => join(home, ".claude.json");
const OPENCODE_FILES = ["opencode.jsonc", "opencode.json"];
const opencodeUserDir = (home: string) => join(home, ".config", "opencode");

export const UNREADABLE = "(unreadable)";
const NAME_MAX = 100;
/** More than this many servers, or names per server, is not a configuration anyone reads; the rest is left out. */
const MAX_SERVERS_PER_FILE = 200;
const MAX_SECRET_NAMES = 50;
/** Views of this many files are remembered (see `views` below). */
const MAX_REMEMBERED_FILES = 500;

type Table = Record<string, unknown>;
const isTable = (value: unknown): value is Table => !!value && typeof value === "object" && !Array.isArray(value);
const tableOf = (value: unknown): Table => (isTable(value) ? value : {});
const textOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const textsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const wordsOf = (command: string): string[] => command.split(/\s+/).filter(Boolean);
const namesOf = (...tables: unknown[]): string[] => [...new Set(tables.flatMap((table) => Object.keys(tableOf(table))))].slice(0, MAX_SECRET_NAMES).map((name) => safeName(name, NAME_MAX));

type Format = "JSON" | "TOML";

/** Where in the text a mistake is — a number only, never the parser's words. */
const atLine = (line: number | undefined) => (line === undefined || !Number.isFinite(line) ? "" : ` (line ${line})`);
const lineOfOffset = (text: string, offset: number) => text.slice(0, offset).split("\n").length;

/** The file's settings as a table, or why not — in our own words. Never throws, whatever the text is. */
function parseText(text: string, format: Format): { table: Table } | { problem: string } {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const invalid = { problem: `is not valid ${format}` };
  let value: unknown;
  if (format === "TOML") {
    try {
      value = parseToml(body);
    } catch (err) {
      return { problem: `is not valid TOML${atLine((err as { line?: number }).line)}` };
    }
  } else {
    try {
      value = JSON.parse(body); // the usual case, and quick — ~/.claude.json can be megabytes
    } catch {
      // Comments and trailing commas are accepted: opencode allows them, and a hand-edited .mcp.json may have them.
      // Only for files of a config's size — the tolerant parser is slow — and guarded: deep nesting overflows its stack.
      if (body.length > CONFIG_MAX_BYTES) return invalid;
      try {
        const errors: ParseError[] = [];
        value = parseJsonc(body, errors, { allowTrailingComma: true });
        if (errors.length > 0) return { problem: `is not valid JSON${atLine(lineOfOffset(body, errors[0]!.offset))}` };
      } catch {
        return invalid;
      }
    }
  }
  return isTable(value) ? { table: value } : { problem: `does not hold ${format === "TOML" ? "a TOML table" : "a JSON object"}` };
}

/** What one server's entry says, with nothing secret in it. */
type Described = Pick<McpServer, "transport" | "summary" | "secretNames" | "enabled">;

const NOTHING_TO_RUN = "(no command or URL)";
const URL_MAX = 300;

/** claude: { type?: "stdio" | "http" | "sse", command, args, env } or { type, url, headers }. */
function describeClaude(entry: Table): Described {
  const command = textOf(entry.command);
  const url = textOf(entry.url);
  const type = textOf(entry.type);
  const transport = type === "stdio" || type === "http" || type === "sse" ? type : type !== null ? "unknown" : command ? "stdio" : url ? "http" : "unknown";
  // A command may have been written as one string ("env KEY=… npx …"): its words are arguments like any other.
  const summary = command ? commandLine(safeCommand([...wordsOf(command), ...textsOf(entry.args)])) : url ? cut(safeUrl(url), URL_MAX) : NOTHING_TO_RUN;
  return { transport, summary, secretNames: namesOf(entry.env, entry.headers), enabled: true };
}

/** codex: { command, args, env } or { url, bearer_token_env_var, http_headers, env_http_headers }, and enabled = false to switch one off. */
function describeCodex(entry: Table): Described {
  const command = textOf(entry.command);
  const url = textOf(entry.url);
  const tokenVariable = textOf(entry.bearer_token_env_var); // the NAME of a variable, not a token
  return {
    transport: command ? "stdio" : url ? "http" : "unknown",
    summary: command ? commandLine(safeCommand([...wordsOf(command), ...textsOf(entry.args)])) : url ? cut(safeUrl(url), URL_MAX) : NOTHING_TO_RUN,
    secretNames: namesOf(entry.env, tokenVariable ? { [tokenVariable]: true } : {}, entry.http_headers, entry.env_http_headers),
    enabled: entry.enabled !== false,
  };
}

/** opencode: { type: "local", command: [program, …args], environment } or { type: "remote", url, headers }, and enabled. */
function describeOpencode(entry: Table): Described {
  const command = typeof entry.command === "string" ? wordsOf(entry.command) : textsOf(entry.command);
  const url = textOf(entry.url);
  const local = entry.type === "local" || (entry.type === undefined && command.length > 0);
  const remote = entry.type === "remote" || (entry.type === undefined && !local && url !== null);
  return {
    transport: local ? "stdio" : remote ? "http" : "unknown",
    summary: local && command.length > 0 ? commandLine(safeCommand(command)) : remote && url ? cut(safeUrl(url), URL_MAX) : NOTHING_TO_RUN,
    secretNames: namesOf(entry.environment, entry.headers),
    enabled: entry.enabled !== false,
  };
}

const DESCRIBE: Record<CliName, (entry: Table) => Described> = { claude: describeClaude, codex: describeCodex, opencode: describeOpencode };

// ---- What is kept of a file ------------------------------------------------------------------------
// Only this — names and descriptions with the secrets already removed — outlives the reading of a
// file: the parsed file itself (tokens, history) is dropped as soon as its view is made.

/** One server as a file lists it. `key` is its name as written (the CLIs' "disabled" lists name it so). */
type Listed = { key: string; name: string } & Described;
/** The servers in one table of a file; "malformed" when the table is there but is not a table. */
type Listing = Listed[] | "malformed";
type View =
  | { kind: "missing" }
  | { kind: "problem"; reason: string }
  | {
      kind: "servers";
      /** The file's own table (mcpServers / mcp_servers / mcp). */
      top: Listing;
      /** ~/.claude.json only: per folder, the servers claude keeps for it and the names it was told to leave off. */
      folders: Map<string, { servers: Listing; disabled: string[] }>;
    };

function listing(cli: CliName, table: unknown): Listing {
  if (table === undefined || table === null) return [];
  if (!isTable(table)) return "malformed";
  return Object.entries(table).slice(0, MAX_SERVERS_PER_FILE).map(([key, entry]) => {
    const described = isTable(entry) ? DESCRIBE[cli](entry) : { transport: "unknown" as const, summary: NOTHING_TO_RUN, secretNames: [], enabled: true };
    return { key, name: cut(key, NAME_MAX), ...described };
  });
}

/** Which file of which CLI, and where its servers are in it. */
type FileKind = "claude-user" | "claude-project" | "codex" | "opencode";
const FORMAT: Record<FileKind, Format> = { "claude-user": "JSON", "claude-project": "JSON", codex: "TOML", opencode: "JSON" };

function viewOf(kind: FileKind, table: Table): View {
  const folders = new Map<string, { servers: Listing; disabled: string[] }>();
  if (kind === "codex") return { kind: "servers", top: listing("codex", table.mcp_servers), folders };
  if (kind === "opencode") return { kind: "servers", top: listing("opencode", table.mcp), folders };
  if (kind === "claude-user") {
    for (const [folder, remembered] of Object.entries(tableOf(table.projects))) {
      const entry = tableOf(remembered);
      const disabled = [...textsOf(entry.disabledMcpServers), ...textsOf(entry.disabledMcpjsonServers)];
      if (entry.mcpServers !== undefined || disabled.length > 0) folders.set(folder, { servers: listing("claude", entry.mcpServers), disabled });
    }
  }
  return { kind: "servers", top: listing("claude", table.mcpServers), folders };
}

export type McpDeps = { home: string; env?: NodeJS.ProcessEnv; log?: (message: string) => void };

/** One look at the configuration: every file is looked at once, however many folders are asked about. */
export type McpReader = {
  /**
   * Every server a session started in `folder` would be given — all three CLIs; within a CLI in that
   * CLI's own order of precedence, so the first entry with a name is the one that counts.
   * `agentRoot`: where the walk up ends for a folder that is not in a repository.
   */
  servers(folder: string, agentRoot: string): McpServer[];
};

export type Mcp = { reader(): McpReader };

/** The enabled servers a session of this kind would really get: per CLI the first entry of each name; for other kinds, the distinct names over all three. */
export function countServers(servers: readonly McpServer[], kind: AgentKind): number {
  const winners = new Map<string, McpServer>();
  for (const server of servers) {
    if (server.name !== UNREADABLE && !winners.has(`${server.cli} ${server.name}`)) winners.set(`${server.cli} ${server.name}`, server);
  }
  const counted = [...winners.values()].filter((server) => server.enabled && (kind === server.cli || (kind !== "claude" && kind !== "codex" && kind !== "opencode")));
  return new Set(counted.map((server) => server.name)).size;
}

/** Where a path really is; the path itself when that cannot be found out. */
function realOrSame(path: string): string {
  try {
    return realPathOf(path);
  } catch {
    return path;
  }
}

/** What tells one state of a file from another without reading it; null when there is nothing to stat. */
function stampOf(path: string): string | null {
  try {
    const stat = statSync(path);
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch {
    return null;
  }
}

export function createMcp(deps: McpDeps): Mcp {
  const { home } = deps;
  // The views of files as they were last read, for as long as the files do not change: a listing of
  // fifty agents, asked for again and again, must not parse ~/.claude.json each time.
  const views = new Map<string, { stamp: string; view: View }>();

  /** Reads a file and keeps only its view. `folder`: for a project file, the folder it sits in — a link there may also lead into that folder. */
  function read(file: string, kind: FileKind, folder?: string): View {
    const text = readConfigText(file, folder ? [home, folder] : [home], kind === "claude-user" ? CLAUDE_JSON_MAX_BYTES : CONFIG_MAX_BYTES);
    if (text.kind === "missing") return { kind: "missing" };
    if (text.kind === "skipped") return { kind: "problem", reason: text.reason };
    try {
      const parsed = parseText(text.text, FORMAT[kind]);
      return "problem" in parsed ? { kind: "problem", reason: parsed.problem } : viewOf(kind, parsed.table);
    } catch {
      return { kind: "problem", reason: "could not be understood" }; // one odd file must never take a listing down
    }
  }

  function remembered(file: string, kind: FileKind, folder?: string): View {
    const stamp = stampOf(file);
    const known = views.get(file);
    if (stamp !== null && known?.stamp === stamp) return known.view;
    const view = read(file, kind, folder);
    if (views.size >= MAX_REMEMBERED_FILES) views.clear();
    if (stamp === null) views.delete(file);
    else views.set(file, { stamp, view });
    return view;
  }

  function reader(): McpReader {
    const realHome = realOrSame(home);
    const seen = new Map<string, View>();
    function load(file: string, kind: FileKind, folder?: string): View {
      let view = seen.get(file);
      if (!view) seen.set(file, (view = remembered(file, kind, folder)));
      return view;
    }

    const from = (cli: CliName, scope: McpServer["scope"], file: string) => ({ cli, scope, source: file, sourceDisplay: displayPath(file, home) });

    function unreadable(cli: CliName, scope: McpServer["scope"], file: string, reason: string): McpServer {
      return { name: UNREADABLE, transport: "unknown", summary: `${displayPath(file, home)} ${reason}`, secretNames: [], enabled: false, ...from(cli, scope, file) };
    }

    /** The servers of one listing as the API shows them. `disabled`: names the CLI has switched off elsewhere. */
    function entries(cli: CliName, scope: McpServer["scope"], file: string, listed: Listing, disabled: ReadonlySet<string> = new Set()): McpServer[] {
      if (listed === "malformed") return [unreadable(cli, scope, file, "lists its MCP servers in a form TDZ does not know")];
      return listed.map(({ key, ...server }) => ({ ...server, enabled: server.enabled && !disabled.has(key), ...from(cli, scope, file) }));
    }

    /** The file's own servers, or the "(unreadable)" entry that says why not. */
    function fromFile(cli: CliName, scope: McpServer["scope"], file: string, kind: FileKind, folder?: string, disabled?: ReadonlySet<string>): McpServer[] {
      const view = load(file, kind, folder);
      if (view.kind === "missing") return [];
      return view.kind === "problem" ? [unreadable(cli, scope, file, view.reason)] : entries(cli, scope, file, view.top, disabled);
    }

    /** The folder and the folders above it that a CLI treats as "the project": up to the repository root, else up to the agent root. */
    function projectChain(folder: string, agentRoot: string): string[] {
      const chain: string[] = [];
      for (let dir = folder; dir !== realHome && dir !== dirname(dir); dir = dirname(dir)) {
        chain.push(dir);
        if (existsSync(join(dir, ".git"))) return chain;
      }
      const rootAt = chain.indexOf(agentRoot);
      return chain.slice(0, rootAt === -1 ? 1 : rootAt + 1);
    }

    function claude(chain: string[]): McpServer[] {
      const userFile = claudeUserFile(home);
      const user = load(userFile, "claude-user");
      // What claude remembers per folder: servers of its own ("local"), and names it was told to leave off.
      const folders = chain.flatMap((dir) => (user.kind === "servers" ? [user.folders.get(dir)].filter((found) => found !== undefined) : []));
      const disabled = new Set(folders.flatMap((found) => found.disabled));
      return [
        ...folders.flatMap((found) => entries("claude", "local", userFile, found.servers, disabled)),
        ...chain.flatMap((dir) => fromFile("claude", "project", join(dir, CLAUDE_PROJECT_FILE), "claude-project", dir, disabled)),
        ...fromFile("claude", "user", userFile, "claude-user", undefined, disabled),
      ];
    }

    function opencode(chain: string[]): McpServer[] {
      const at = (dir: string, scope: McpServer["scope"], folder?: string) => OPENCODE_FILES.flatMap((name) => fromFile("opencode", scope, join(dir, name), "opencode", folder));
      return [...chain.flatMap((dir) => at(dir, "project", dir)), ...at(opencodeUserDir(home), "user")];
    }

    return {
      servers(folder, agentRoot) {
        try {
          // The CLIs know a folder by where it really is (a session's working directory is resolved the same way).
          const chain = projectChain(realOrSame(folder), realOrSame(agentRoot));
          return [...claude(chain), ...fromFile("codex", "user", codexConfigFile(home, deps.env), "codex"), ...opencode(chain)];
        } catch (err) {
          // Nothing above should throw; if something does, this folder shows no servers rather than the whole listing failing.
          deps.log?.(`could not read the MCP configuration for ${folder}: ${(err as Error).message}`);
          return [];
        }
      },
    };
  }

  return { reader };
}
