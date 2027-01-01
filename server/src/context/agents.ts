// Agents as the API shows them: what discovery found on disk, joined with what TDZ remembers
// about each folder (launch profile, note, colour) and the sessions running from it — plus the
// cascade of one folder, and creating a new agent folder.
import { symlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AgentDetail, AgentKind, AgentSummary, CliName, ContextLevel, InstructionDoc, KbRef, McpServer, Session } from "../../../shared/api.ts";
import type { Accounts } from "../accounts/index.ts";
import { NO_META } from "../db/agent-meta.ts";
import type { AgentMeta, AgentMetaStore } from "../db/agent-meta.ts";
import type { RootRow } from "../db/agent-roots.ts";
import { parseCommand } from "../db/profiles.ts";
import type { ProfileStore } from "../db/profiles.ts";
import { createFile, isDir, lstatOrNull, makeDirs, realPathOf, statOrNull } from "../disk.ts";
import { badInput, notFound, wrongState } from "../errors.ts";
import { cleanName } from "../names.ts";
import { displayPath, expandHome, isInside } from "../paths.ts";
import { guessAgentKind } from "../sessions/command.ts";
import { resolveCwd } from "../sessions/cwd.ts";
import type { Discovery, FoundAgent } from "./discovery.ts";
import { diskFailure } from "./files.ts";
import { countServers } from "./mcp.ts";
import type { Mcp, McpReader } from "./mcp.ts";
import { brokenInstructionLinks, describeSkill, findKbDir, findSkills, findSkillsIn, hasInstructions, readInstructionFile, readInstructions } from "./folder.ts";
import type { FolderOptions } from "./folder.ts";
import type { Roots } from "./roots.ts";
import type { Scope, ScopeReader } from "./scope.ts";
import { planNewSkill } from "./skill-plan.ts";
import { CLI_NAMES } from "./settings.ts";
import type { ContextSettingsStore } from "./settings.ts";

const NOTE_MAX = 2000;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const MAX_NEW_DEPTH = 8; // as deep as a scan can look
/** One folder name of a new agent: no leading dot, nothing a shell or a URL would trip over. */
const FOLDER_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
/** Colours from the app's ink-and-red palette, for folders the person has not picked a colour for. */
const AGENT_PALETTE = ["#ff4a3d", "#ff5c8a", "#ffb03a", "#4fd1a0", "#8aa6ad", "#d98c98", "#7fa6d6", "#c7a0d0", "#c9d6a3", "#ff8552"];

export type AgentsDeps = {
  roots: Roots;
  meta: AgentMetaStore;
  profiles: ProfileStore;
  /** Looks up an account an agent is to keep. */
  accounts: Pick<Accounts, "find">;
  settings: ContextSettingsStore;
  scope: Scope;
  discovery: Discovery;
  home: string;
  /** The sessions as they are now, for counting an agent's live ones. */
  sessions: () => Session[];
  /** The knowledge base in a folder, as the cascade shows it. */
  kbRef: (realDir: string) => Promise<KbRef>;
  /** The CLIs' MCP configuration, read for showing. */
  mcp: Mcp;
};

/** What a session started from an agent folder needs to know. */
export type AgentLaunch = { path: string; name: string; cwd: string; profileId: string | null; command: string | null; account: string | null };

function parseBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
  return body as Record<string, unknown>;
}

/** A colour for a folder that is not in any listing (so has none assigned): always the same one for the same path. */
const colorByPath = (path: string) => AGENT_PALETTE[createHash("sha1").update(path).digest()[0]! % AGENT_PALETTE.length]!;

/** Is `path` inside `root` (or the root itself) once every link is followed? A path that cannot be followed is not. */
function reallyInside(root: string, path: string): boolean {
  try {
    return isInside(realPathOf(root), realPathOf(path));
  } catch {
    return false;
  }
}

function newAgentTemplate(name: string): string {
  return `# ${name}

Instructions for the agent that works in this folder.
They are read together with the instructions in the folders above it.
`;
}

export type Agents = ReturnType<typeof createAgents>;

export function createAgents(deps: AgentsDeps) {
  const { roots, meta, profiles, scope, discovery, home } = deps;

  /** What reading a folder needs, with the scope rule's view of this moment. */
  function folderOptions(reader: ScopeReader = scope.reader()): FolderOptions {
    return { settings: deps.settings.get(), home, inScope: reader.inScope };
  }

  /** An agent folder from a request: an existing folder that is an agent root or really lies inside one. */
  function locate(value: unknown): { root: RootRow; path: string } {
    if (typeof value !== "string" || value === "") throw badInput("a path is required");
    if (value.includes("\0") || !isAbsolute(value) || resolve(value) !== value) throw badInput('the path must be absolute and plain: no "..", "." or doubled or trailing "/"');
    const root = roots.containing(value);
    if (!root) throw badInput(`${value} is not inside one of your agent roots`);
    if (!isDir(value)) throw notFound("folder");
    // A link inside the root that leads out of it is not a folder of the root.
    if (!reallyInside(root.path, value)) throw badInput(`${value} leads outside the agent root ${displayPath(root.path, home)}`);
    return { root, path: value };
  }

  function liveCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const session of deps.sessions()) {
      if (session.agentPath === null || (session.status !== "starting" && session.status !== "running")) continue;
      counts.set(session.agentPath, (counts.get(session.agentPath) ?? 0) + 1);
    }
    return counts;
  }

  /** The mascot: the profile's, else guessed from the command — as for sessions. */
  function kindOf(stored: AgentMeta): AgentKind {
    const profile = stored.profileId ? profiles.find(stored.profileId) : null;
    if (profile) return profile.agent;
    return stored.command === null ? "custom" : guessAgentKind(stored.command);
  }

  function summarise(found: FoundAgent, root: RootRow, stored: AgentMeta, live: Map<string, number>, mcp: McpReader): AgentSummary {
    const kind = kindOf(stored);
    return {
      path: found.path,
      display: displayPath(found.path, home),
      name: found.name,
      rootId: root.id,
      relPath: found.relPath,
      depth: found.depth,
      hasInstructions: found.hasInstructions,
      skillCount: found.skillCount,
      hasKb: found.kbDir !== null,
      profileId: stored.profileId,
      command: stored.command,
      kind,
      note: stored.note,
      color: stored.color ?? colorByPath(found.path),
      hidden: stored.hidden,
      liveSessions: live.get(found.path) ?? 0,
      project: stored.project,
      account: stored.account,
      mcpCount: countServers(mcp.servers(found.path, root.path), kind),
    };
  }

  /**
   * The agents of a root as a scan lists them, with what is remembered about each — after giving
   * every one that has no colour yet the palette colour the fewest of them have. The choice is
   * remembered: a folder keeps its colour when others come and go, and a root full of agents
   * does not end up with a handful of colours used four times each.
   */
  function listed(root: RootRow): { found: FoundAgent; stored: AgentMeta }[] {
    const found = discovery.scan(root.path).agents;
    const stored = meta.below(root.path);
    const uses = new Map(AGENT_PALETTE.map((color) => [color, 0]));
    for (const agent of found) {
      const color = stored.get(agent.path)?.color;
      if (color && uses.has(color)) uses.set(color, uses.get(color)! + 1);
    }
    return found.map((agent) => {
      let remembered = stored.get(agent.path) ?? NO_META;
      if (remembered.color === null) {
        const color = AGENT_PALETTE.reduce((least, candidate) => (uses.get(candidate)! < uses.get(least)! ? candidate : least));
        uses.set(color, uses.get(color)! + 1);
        remembered = { ...remembered, color };
        meta.set(agent.path, remembered);
      }
      return { found: agent, stored: remembered };
    });
  }

  /** One folder looked at directly, whether or not a scan would list it. */
  function look(root: RootRow, path: string, options: FolderOptions): FoundAgent {
    const relPath = relative(root.path, path).split(sep).join("/");
    return {
      path,
      relPath,
      depth: relPath === "" ? 0 : relPath.split("/").length,
      name: basename(path),
      hasInstructions: hasInstructions(path, options.settings),
      skillCount: findSkills(path, options.settings).length,
      kbDir: findKbDir(path, options),
    };
  }

  /** One folder's summary, read now — not from the remembered scan, so it agrees with a cascade read at the same moment. */
  function summaryOf(root: RootRow, path: string, options = folderOptions(), mcp = deps.mcp.reader()): AgentSummary {
    if (meta.get(path).color === null) listed(root); // a listed agent gets its colour here, as it would in the listing
    return summarise(look(root, path, options), root, meta.get(path), liveCounts(), mcp);
  }

  async function level(dir: string, kind: ContextLevel["kind"], options: FolderOptions): Promise<ContextLevel> {
    const kbDir = findKbDir(dir, options);
    return {
      dir,
      display: displayPath(dir, home),
      kind,
      instructions: readInstructions(dir, options),
      skills: findSkills(dir, options.settings).map((skill) => describeSkill(skill, options)),
      kb: kbDir ? await deps.kbRef(kbDir) : null,
      brokenLinks: brokenInstructionLinks(dir, options.settings.instructionNames),
      newSkill: planNewSkill(dir, roots.containing(dir)?.path ?? null, options.settings),
    };
  }

  /** A CLI's user-level context: its one instructions file and its skills folder, wherever the settings say they are. */
  function globalLevel(cli: CliName, options: FolderOptions): ContextLevel {
    const paths = options.settings.clis[cli];
    const instructions = expandHome(paths.instructions, home);
    const skillsDir = expandHome(paths.skills, home);
    const dir = dirname(instructions);
    const doc = readInstructionFile(instructions, options);
    // Named relative to the CLI's folder ("skills"); a skills folder kept elsewhere is named in full.
    const via = isInside(dir, skillsDir) ? relative(dir, skillsDir).split(sep).join("/") : skillsDir;
    return {
      dir,
      display: displayPath(dir, home),
      kind: "global",
      cli,
      instructions: doc ? [doc] : [],
      skills: findSkillsIn([{ via, path: skillsDir }]).map((skill) => describeSkill(skill, options)),
      kb: null,
      brokenLinks: brokenInstructionLinks(dir, [basename(instructions)]),
      newSkill: { via, links: [] },
    };
  }

  async function detail(root: RootRow, path: string): Promise<AgentDetail> {
    const reader = scope.reader();
    const options = folderOptions(reader);
    const levels: ContextLevel[] = [];
    // From the folder up to its root: every folder, also those with nothing in them.
    for (let dir = path; ; dir = dirname(dir)) {
      levels.push(await level(dir, dir === path ? "agent" : dir === root.path ? "root" : "parent", options));
      if (dir === root.path) break;
    }
    // Above the root: only while the folders keep having context of their own.
    for (const dir of reader.chainAbove(root.path)) levels.push(await level(dir, "parent", options));
    for (const cli of CLI_NAMES) levels.push(globalLevel(cli, options));
    const mcp = deps.mcp.reader();
    return { ...summaryOf(root, path, options, mcp), levels, mcp: mcp.servers(path, root.path) };
  }

  /** The instruction name a new agent's file gets, and the names linked to it: as asked, else what the root folder itself does. */
  function namesForNewAgent(root: RootRow, input: Record<string, unknown>, options: FolderOptions): { file: string; links: string[] } {
    const known = options.settings.instructionNames;
    const isKnown = (name: unknown): name is string => typeof name === "string" && known.includes(name);
    const rootDocs: InstructionDoc[] = readInstructions(root.path, options);
    let file: string;
    if (input.instructionName === undefined || input.instructionName === null) file = rootDocs[0]?.names[0] ?? known[0]!;
    else if (isKnown(input.instructionName)) file = input.instructionName;
    else throw badInput(`instructionName must be one of: ${known.join(", ")}`);
    let links: string[];
    if (input.linkNames === undefined || input.linkNames === null) {
      links = (rootDocs.find((doc) => doc.names.includes(file))?.names ?? []).filter((name) => name !== file);
    } else {
      if (!Array.isArray(input.linkNames) || !input.linkNames.every(isKnown)) throw badInput(`linkNames must be a list of: ${known.join(", ")}`);
      links = [...new Set(input.linkNames as string[])].filter((name) => name !== file);
    }
    return { file, links };
  }

  return {
    list(): { roots: ReturnType<Roots["list"]>; agents: AgentSummary[] } {
      const live = liveCounts();
      const mcp = deps.mcp.reader(); // one look at the CLIs' configuration for the whole listing
      const agents: AgentSummary[] = [];
      for (const root of roots.rows()) {
        for (const { found, stored } of listed(root)) agents.push(summarise(found, root, stored, live, mcp));
      }
      return { roots: roots.list(), agents };
    },

    detail(value: unknown): Promise<AgentDetail> {
      const { root, path } = locate(value);
      return detail(root, path);
    },

    /** The MCP servers a session started in this folder would be given (the `mcp` of detail(), on its own). */
    mcp(value: unknown): McpServer[] {
      const { root, path } = locate(value);
      return deps.mcp.reader().servers(path, root.path);
    },

    /** Changes what TDZ remembers about a folder; only the fields given. */
    patchMeta(body: unknown): AgentSummary {
      const input = parseBody(body);
      const { root, path } = locate(input.path);
      const next = { ...meta.get(path) };
      if (input.profileId !== undefined) {
        if (input.profileId !== null && (typeof input.profileId !== "string" || !profiles.find(input.profileId))) throw badInput("unknown profile");
        next.profileId = input.profileId as string | null;
      }
      if (input.command !== undefined) next.command = input.command === null ? null : parseCommand(input.command);
      if (input.note !== undefined) {
        if (typeof input.note !== "string") throw badInput("note must be text");
        // Line breaks are part of a note; other invisible characters are not.
        const note = input.note.split("\n").map(cleanName).join("\n").trim();
        if (note.length > NOTE_MAX) throw badInput(`note is longer than ${NOTE_MAX} characters`);
        next.note = note;
      }
      if (input.color !== undefined) {
        if (input.color !== null && (typeof input.color !== "string" || !COLOR.test(input.color))) throw badInput('color must be a hex color like "#ff4a3d"');
        next.color = input.color === null ? null : (input.color as string).toLowerCase();
      }
      if (input.hidden !== undefined) {
        if (typeof input.hidden !== "boolean") throw badInput("hidden must be true or false");
        next.hidden = input.hidden;
      }
      if (input.project !== undefined) next.project = input.project === null ? null : resolveCwd(input.project); // must exist; "~" accepted; null forgets it
      if (input.account !== undefined) {
        if (input.account !== null && (typeof input.account !== "string" || !deps.accounts.find(input.account))) throw badInput("unknown account");
        next.account = input.account as string | null;
      }
      meta.set(path, next);
      return summaryOf(root, path);
    },

    /** Makes the folder (if needed), an instructions file from a short template, and the link names. Never overwrites. */
    async create(body: unknown): Promise<AgentDetail> {
      const input = parseBody(body);
      const root = typeof input.rootId === "string" ? roots.rows().find((row) => row.id === input.rootId) : undefined;
      if (!root) throw notFound("agent root");
      if (!isDir(root.path)) throw wrongState(`the agent root ${displayPath(root.path, home)} is not there (any more)`);
      const options = folderOptions();
      const reserved = new Set([...options.settings.skillDirs.map((dir) => dir.split("/")[0]!), ...options.settings.kbDirs, "node_modules"].map((name) => name.toLowerCase()));
      const segments = typeof input.relPath === "string" ? input.relPath.split("/") : [];
      if (segments.length === 0 || segments.length > MAX_NEW_DEPTH || !segments.every((segment) => FOLDER_NAME.test(segment) && !segment.includes(".."))) {
        throw badInput(`relPath: a folder path like "neon" or "team/neon" — letters, digits, ".", "-" and "_", not starting with ".", at most ${MAX_NEW_DEPTH} levels`);
      }
      const clash = segments.find((segment) => reserved.has(segment.toLowerCase()));
      if (clash) throw badInput(`relPath: "${clash}" is a name TDZ reads as a skills or knowledge-base folder; an agent there would not be found`);
      const dir = join(root.path, ...segments);
      if (!reallyInside(root.path, dir)) throw badInput(`${dir} leads outside the agent root`);
      const existing = lstatOrNull(dir);
      if (existing && !statOrNull(dir)?.isDirectory()) throw wrongState(`${displayPath(dir, home)} exists and is not a folder`);
      const { file, links } = namesForNewAgent(root, input, options);
      // Anything already under an instruction name — a file, a link, even a dangling one — means this folder is spoken for.
      const present = options.settings.instructionNames.filter((name) => lstatOrNull(join(dir, name)));
      if (present.length > 0) throw wrongState(`${displayPath(dir, home)} already has ${present.join(" and ")}`);

      try {
        makeDirs(dir);
        createFile(join(dir, file), newAgentTemplate(basename(dir)));
        for (const name of links) symlinkSync(file, join(dir, name)); // relative: the folder can be moved or cloned
      } catch (err) {
        throw diskFailure(err, `could not create the agent in ${displayPath(dir, home)}`);
      } finally {
        discovery.invalidate();
      }
      return detail(root, dir);
    },

    /** Where and how a session from this folder starts. */
    launch(value: unknown): AgentLaunch {
      const { path } = locate(value);
      const stored = meta.get(path);
      return { path, name: basename(path), cwd: realPathOf(path), profileId: stored.profileId, command: stored.command, account: stored.account };
    },

    /** Remembers how the folder was last launched by hand: a profile, or a command (which then replaces the profile), and the account. */
    saveLaunch(path: string, launch: { profileId?: string; command?: string; account?: string }): void {
      if (launch.account !== undefined) meta.set(path, { ...meta.get(path), account: launch.account });
      const stored = meta.get(path);
      if (launch.profileId !== undefined) meta.set(path, { ...stored, profileId: launch.profileId });
      else if (launch.command !== undefined) meta.set(path, { ...stored, profileId: null, command: launch.command });
    },

    /** Remembers the project folder a session from this agent was just started on (as typed in the request; it exists). */
    saveProject(path: string, project: string): void {
      meta.set(path, { ...meta.get(path), project: resolveCwd(project) });
    },
  };
}
