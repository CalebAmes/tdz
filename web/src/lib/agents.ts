// Pure helpers for the Agents pages: the tree of agents under each root, how a level of the
// cascade is named, how an instructions document is shown under all its names, and the small
// rules about names and paths. Plain TypeScript with no browser or React imports, so Node can
// run its tests directly.
import { CLI_INSTRUCTION_NAMES } from '../../../shared/api.ts';
import type { AbsPath, AgentRoot, AgentSummary, CliName, ContextLevel, InstructionDoc, Skill } from '../../../shared/api.ts';

// ---- routes ----
// Folders are addressed by their absolute path in the query string: it survives a reload and
// any character a folder name can hold (spaces, "#", "?", "%").

/** The page of one agent folder. */
export const agentPagePath = (path: AbsPath) => '/agents/view?path=' + encodeURIComponent(path);
/** The editor for one file. `agent` is the agent page it was opened from: where BACK goes, and whose cascade names the skill folder. */
export const filePagePath = (file: AbsPath, agent?: AbsPath | null) => '/agents/edit?path=' + encodeURIComponent(file) + (agent ? '&agent=' + encodeURIComponent(agent) : '');

// ---- paths ----

export const baseName = (path: string) => path.slice(path.replace(/\/+$/, '').lastIndexOf('/') + 1).replace(/\/+$/, '');
export const joinPath = (dir: string, name: string) => (dir.endsWith('/') ? dir : dir + '/') + name;
/** "~/.claude/CLAUDE.md" → "/Users/kai/.claude/CLAUDE.md"; anything not starting with "~" is returned as it is. */
export const expandHome = (path: string, home: string) => (path === '~' ? home : path.startsWith('~/') ? joinPath(home, path.slice(2)) : path);
/** True when `path` is `dir` itself or lies inside it. */
export const isInside = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith('/') ? dir : dir + '/');

/**
 * "~/agents/clients/acme-industries/neon" → "~/agents/cl…ries/neon": a long path cut in the
 * middle, because both ends matter (where it starts, and the folder it names). The end gets the
 * larger share, and never less than the whole last segment when that fits.
 */
export function truncateMiddle(text: string, max: number): string {
  if (max < 5 || text.length <= max) return text;
  const room = max - 1; // one for the ellipsis
  const last = text.slice(text.lastIndexOf('/'));
  const tail = last.length > 1 && last.length <= room - 2 ? Math.max(last.length, Math.ceil(room * 0.6)) : Math.ceil(room * 0.6);
  return text.slice(0, room - tail) + '…' + text.slice(text.length - tail);
}

// ---- the tree of agents ----

/** Deeper rows are not indented further: a phone has no room, and the path on the row says where it is. */
export const MAX_INDENT = 3;

export type TreeRow = {
  agent: AgentSummary;
  /** How many agents of this tree it sits under (0 for the root), capped at MAX_INDENT. */
  indent: number;
  /** The folders between it and the agent it is drawn under that are not agents themselves, e.g. "team/" for team/sake
   *  when team holds no context of its own. "" when its parent folder is the row it is drawn under. */
  via: string;
};

export type RootTree = {
  root: AgentRoot;
  rows: TreeRow[];
  /** Agents left out because they are hidden (0 when hidden ones are shown). */
  hidden: number;
  /** Running sessions under this root, hidden agents included. */
  live: number;
};

const segments = (relPath: string) => (relPath === '' ? [] : relPath.split('/'));

/** Parents before children, siblings by name: compares the paths folder by folder. */
function byRelPath(a: AgentSummary, b: AgentSummary): number {
  const as = segments(a.relPath);
  const bs = segments(b.relPath);
  for (let i = 0; i < Math.min(as.length, bs.length); i++) {
    const order = as[i]!.localeCompare(bs[i]!, undefined, { numeric: true, sensitivity: 'base' });
    if (order !== 0) return order;
  }
  return as.length - bs.length;
}

/**
 * One tree per root, in the order the roots were given. The server's list is flat; an agent is
 * drawn under the nearest agent above it that is on show, and the folders skipped on the way
 * (not agents, or hidden) are kept as `via` so the row can still say where it lives.
 */
export function buildAgentTrees(roots: readonly AgentRoot[], agents: readonly AgentSummary[], showHidden: boolean): RootTree[] {
  return roots.map((root) => {
    const mine = agents.filter((a) => a.rootId === root.id).sort(byRelPath);
    const shown = showHidden ? mine : mine.filter((a) => !a.hidden);
    const indentOf = new Map<string, number>(); // relPath → indent, uncapped
    const rows = shown.map((agent): TreeRow => {
      const parts = segments(agent.relPath);
      // the nearest ancestor that has a row: try ever shorter prefixes of the path
      let above = parts.length - 1;
      while (above >= 0 && !indentOf.has(parts.slice(0, above).join('/'))) above--;
      const indent = above < 0 ? 0 : indentOf.get(parts.slice(0, above).join('/'))! + 1;
      indentOf.set(agent.relPath, indent);
      const skipped = above < 0 ? parts.slice(0, -1) : parts.slice(above, -1);
      return { agent, indent: Math.min(indent, MAX_INDENT), via: skipped.length > 0 ? skipped.join('/') + '/' : '' };
    });
    return { root, rows, hidden: mine.length - shown.length, live: mine.reduce((n, a) => n + a.liveSessions, 0) };
  });
}

/** The little facts on a row: "instructions", "2 skills", "kb". */
export function agentBadges(agent: Pick<AgentSummary, 'hasInstructions' | 'skillCount' | 'hasKb'>): string[] {
  const out: string[] = [];
  if (agent.hasInstructions) out.push('instructions');
  if (agent.skillCount > 0) out.push(agent.skillCount + (agent.skillCount === 1 ? ' skill' : ' skills'));
  if (agent.hasKb) out.push('kb');
  return out;
}

/** Has the person said how to launch this agent? (A profile, or a command of its own.) */
export const hasLaunch = (agent: Pick<AgentSummary, 'profileId' | 'command'>) => agent.profileId !== null || (agent.command !== null && agent.command.trim() !== '');

/** Case-insensitive match on the name, the path below the root and the note; every word must match. */
export function filterAgents<T extends Pick<AgentSummary, 'name' | 'relPath' | 'note'>>(agents: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...agents];
  return agents.filter((a) => {
    const hay = (a.name + ' ' + a.relPath + ' ' + a.note).toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

// ---- the cascade ----

export type LevelLabel = {
  /** The stencil on the level: what this folder is to the agent. */
  role: 'THIS AGENT' | 'FOLDER ABOVE' | 'ROOT' | 'GLOBAL';
  /** The folder's name, or the CLI's for a global level. */
  name: string;
  /** The agent's own folder is also a registered root. */
  alsoRoot: boolean;
};

/**
 * `index` is the level's position in AgentDetail.levels: 0 is the agent's own folder, and the server calls that one
 * "agent" even when it is a registered root — so the caller says so (`agentIsRoot`: AgentSummary.depth === 0).
 */
export function levelLabel(level: Pick<ContextLevel, 'kind' | 'dir' | 'cli'>, index: number, agentIsRoot = false): LevelLabel {
  if (level.kind === 'global') return { role: 'GLOBAL', name: level.cli ?? baseName(level.dir), alsoRoot: false };
  const name = baseName(level.dir);
  if (index === 0) return { role: 'THIS AGENT', name, alsoRoot: agentIsRoot || level.kind === 'root' };
  return { role: level.kind === 'root' ? 'ROOT' : 'FOLDER ABOVE', name, alsoRoot: false };
}

/** A folder on the way up that adds nothing: drawn as a thin link in the chain, not as a card. (A link that leads nowhere is
 *  something to show, so a folder with one is not empty.) */
export const isEmptyLevel = (level: Pick<ContextLevel, 'instructions' | 'skills' | 'kb' | 'brokenLinks'>) =>
  level.instructions.length === 0 && level.skills.length === 0 && level.kb === null && level.brokenLinks.length === 0;

// What each CLI reads is best knowledge (CLI_INSTRUCTION_NAMES in the contract) and only about instruction file names in a
// folder; nothing here makes a claim about skills folders.

/** Does this CLI read the document, under any of the names it has in its folder? */
export const cliReads = (cli: CliName, doc: Pick<InstructionDoc, 'names'>) => doc.names.some((name) => CLI_INSTRUCTION_NAMES[cli].includes(name));

/** "AGENTS.md", or "AGENTS.md, else CLAUDE.md" for a CLI that takes the first it finds. */
export const cliReadsText = (cli: CliName) => CLI_INSTRUCTION_NAMES[cli].join(', else ');

/**
 * What a level hands down, in a few words: "instructions · 2 skills · kb", or "nothing". With the CLI the agent is started
 * with, instructions that CLI does not read in that folder are said to be just that (a CLI's own global level is not judged:
 * its file is the one that CLI reads by definition).
 */
export function levelSummary(level: Pick<ContextLevel, 'kind' | 'instructions' | 'skills' | 'kb' | 'brokenLinks'>, cli: CliName | null = null): string {
  const parts = agentBadges({ hasInstructions: level.instructions.length > 0, skillCount: level.skills.length, hasKb: level.kb !== null });
  if (cli && level.kind !== 'global' && level.instructions.length > 0 && !level.instructions.some((doc) => cliReads(cli, doc))) parts[0] = 'instructions not read by ' + cli;
  if (level.brokenLinks.length > 0) parts.push(level.brokenLinks.length === 1 ? 'broken link' : level.brokenLinks.length + ' broken links');
  return parts.length > 0 ? parts.join(' · ') : 'nothing';
}

/** The first lines of a text for a peek at it, and how many lines were left out. */
export function firstLines(content: string, max: number): { lines: string[]; more: number } {
  const all = content.replace(/\s+$/, '').split('\n');
  return { lines: all.slice(0, max), more: Math.max(0, all.length - max) };
}

/** Which global level the agent's own CLI reads, from its launch kind; null for shells and custom commands. */
export const cliOfKind = (kind: string): CliName | null => (kind === 'claude' || kind === 'codex' || kind === 'opencode' ? kind : null);

// ---- instruction documents ----

export type DocName = {
  name: string;
  /** The path the editor opens for this name (the name in the level's folder, link or not). */
  path: AbsPath;
  /** This name is a link (to the first name, or to a file elsewhere). */
  link: boolean;
};

export type DocNames = {
  names: DocName[];
  /** Set when even the first name is a link: the real file lives somewhere else (its display path). */
  elsewhere: string | null;
};

/**
 * One document under all its names. The contract lists the real file's name first, so
 * ["AGENTS.md", "CLAUDE.md"] reads "AGENTS.md · CLAUDE.md →". When the real file is not in this
 * folder at all (a link leading elsewhere), every name is a link and `elsewhere` says where to.
 */
export function docNames(doc: Pick<InstructionDoc, 'path' | 'display' | 'names'>, levelDir: AbsPath): DocNames {
  const first = doc.names[0];
  const local = first !== undefined && doc.path === joinPath(levelDir, first);
  return {
    names: doc.names.map((name, i) => ({ name, path: joinPath(levelDir, name), link: i > 0 || !local })),
    elsewhere: local ? null : doc.display,
  };
}

/** How a new agent's instructions are set up: which name is the real file, which other names are links to it. */
export type InstructionHabit = { real: string; links: string[] };

/**
 * What a new agent under a root gets unless the person says otherwise: the same arrangement the
 * root itself uses (AGENTS.md real, CLAUDE.md a link to it), as long as those names still count
 * as instructions; without a root document, the preferred name alone.
 */
export function rootHabit(instructionNames: readonly string[], rootDoc: Pick<InstructionDoc, 'names'> | undefined): InstructionHabit {
  const known = rootDoc?.names.filter((n) => instructionNames.includes(n)) ?? [];
  const real = known[0] ?? instructionNames[0] ?? 'AGENTS.md';
  return { real, links: known.slice(1) };
}

// ---- skills ----

/** The skill a file belongs to, looked up in a cascade: the one whose folder holds the file. */
export function skillOfFile(levels: readonly ContextLevel[], file: AbsPath): Skill | null {
  for (const level of levels) {
    const skill = level.skills.find((s) => isInside(file, s.dir) && file !== s.dir);
    if (skill) return skill;
  }
  return null;
}

export const hasSkillNamed = (level: Pick<ContextLevel, 'skills'>, name: string) => level.skills.some((s) => s.name.toLowerCase() === name.toLowerCase());

// ---- names the person types ----

/** A skill is a folder name: letters, digits, "-" and "_". */
export const isValidSkillName = (name: string) => /^[A-Za-z0-9_-]{1,64}$/.test(name);
/** A file inside a skill folder: one path segment, not hidden, with an extension. */
export const isValidFileName = (name: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name) && name.includes('.') && !name.endsWith('.');

/** What is wrong with a new agent's folder (relative to its root, "neon" or "team/neon"), in words; null when it is fine.
 *  The contract's rule per segment: letters, digits, ".", "-", "_"; not starting with ".". */
export function relPathProblem(relPath: string): string | null {
  const parts = relPath.split('/');
  if (parts.some((p) => p === '')) return 'Folder names separated by single slashes, e.g. neon or team/neon';
  if (parts.some((p) => p.startsWith('.'))) return 'A folder name cannot start with a dot';
  if (parts.some((p) => !/^[A-Za-z0-9._-]+$/.test(p))) return 'Letters, digits, . - and _ only';
  return null;
}

// ---- small formats ----

/** 0 -> "0 B", 1536 -> "1.5 KB", 2_200_000 -> "2.1 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10 * 1024 ? 1 : 0) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}
