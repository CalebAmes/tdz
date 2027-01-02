// The contract between the TDZ server and the browser app (REST + WebSocket).
// Types and constants only — this file is imported by both sides, so it must stay free of
// runtime dependencies and use erasable TypeScript only.

import type { ThemeId } from "./themes.ts";

/** Which mascot/colour a session gets, and which commands the fake agents can stand in for. */
export type AgentKind = "claude" | "codex" | "opencode" | "shell" | "custom";

export type SessionStatus =
  | "starting" // host process launched, not yet reporting
  | "running" // the command is alive
  | "exited" // the command ended (see exitCode / signal)
  | "lost"; // the host process vanished without reporting an exit (reboot, crash)

export type Session = {
  id: string;
  /** The name the person typed (`named`), else the one the server made up from the command and the folder: "claude · neon-market",
   *  with a number when another live session had the same one at its start ("claude · neon-market 2"; it keeps its number).
   *  A plain shell's follows `folder`, and gets its number anew there.
   *  What to call a session in the UI is not this alone: see shared/session-name.ts. */
  name: string;
  /** True when the person typed the name. */
  named: boolean;
  /** What the program in the session says it is about, from its terminal title: one clean line of at most 80 characters, without the
   *  mark an agent puts in front. Null when there is none, or when it only repeats the folder, the program or the machine
   *  (server/src/sessions/title.ts). Changes at most about once a second. An ended session keeps its last one. */
  title: string | null;
  agent: AgentKind;
  /** The command line as it was launched (after fake-agent substitution). Empty for a plain login shell. */
  command: string;
  /** Profile it was started from, if that still exists. */
  profileId: string | null;
  /** The folder it was started in: what a restart starts in again. */
  cwd: string;
  /** Where the shell is now, when that is another folder than `cwd`: for a plain shell in tmux, and for a tmux session TDZ is
   *  attached to while a shell is what its pane shows. Known within some seconds. Null otherwise (agents, shells outside tmux). */
  folder: string | null;
  status: SessionStatus;
  exitCode: number | null;
  signal: string | null;
  /** ISO timestamps. */
  createdAt: string;
  exitedAt: string | null;
  /** Where it stands among the sessions: the higher, the nearer the top. A new session gets the highest, a restarted one the place above
   *  the one it was made from; after that only the person changes it. No two have the same, and the numbers mean nothing else. */
  place: number;
  /** When the terminal's visible screen last changed (ISO), or null if never. Drives the "quiet for…" light.
   *  Repainting the same frame does not count, so a program waiting at a prompt reads as quiet. */
  lastOutputAt: string | null;
  /** Last non-empty line on the screen, plain text, trimmed and cut to LAST_LINE_MAX. */
  lastLine: string;
  cols: number;
  rows: number;
  /** How many browser terminals show this session right now. One kept in the background (see "background" below) is not counted. */
  viewers: number;
  /** True when this session was launched with the fake agents. */
  fake: boolean;
  /** The agent folder this session was started from, if any (absolute path), and its display name. */
  agentPath: string | null;
  agentName: string | null;
  /** Set while the agent itself says it is waiting for the person (a hook fired, or its screen shows one of the known question
   *  wordings); null otherwise. Cleared when the person types into the session (except a question that is on its screen at that
   *  moment — that one clears when its wording is gone), when the agent says so (tdz-signal clear), and for a question seen on
   *  the screen when its wording is gone. Kept across TDZ restarts, and also while a tmux-launched session is shown as
   *  detached (it is still running in tmux and its hooks still reach TDZ). See "Signals". */
  attention: Attention | null;
  /** Git facts about where the session works (its project if it has one, else `folder`, else `cwd`), refreshed every so often; null when
   *  that is not in a repository. */
  git: { branch: string | null; dirty: boolean; worktree: boolean } | null;
  /** For an agent started "on a project": the folder it was told to work in (TDZ_PROJECT), else null. */
  project: string | null;
  /** Set when this session's terminal is a tmux client. See "tmux". */
  tmux: { name: string; role: "attach" | "launch" } | null;
  /** The account it runs in (see "Accounts"); a restart runs in the same one. Null: its command is not one TDZ chooses an account
   *  for. May name one that was removed since. */
  account: string | null;
  /** It runs the CLI's own sign-in for `account`, nothing else. */
  signIn: boolean;
  /** A message TDZ will send to it later, or that it stopped on a usage limit. See "The clock". */
  clock: SessionClock | null;
  /** Set while it is being moved to another account, and until what came of that has been seen. See "Switching". */
  switching: AccountSwitch | null;
  /** The last time TDZ moved it to another account by itself; null again once the person moves it. See "The clock". */
  moved: { from: string; to: string; at: string } | null;
  /** What this session does at a usage limit, where that was chosen for it. */
  atLimit: AtLimitChoice;
};

/** A session's own choice for the two settings of the same name. Null: it follows the setting, also when that changes. */
export type AtLimitChoice = { autoSwitch: boolean | null; autoContinue: boolean | null };

export type Attention = {
  /** "needs-input" = asking something / wants permission; "turn-done" = finished its turn and is waiting for the next prompt. */
  kind: "needs-input" | "turn-done";
  /** Where the knowledge comes from: the CLI's own hook, or TDZ reading the screen. */
  source: "hook" | "screen";
  at: string;
  /** Short text from the hook if it gave one (e.g. "Claude needs your permission to use Bash"), else "". */
  message: string;
};

export const LAST_LINE_MAX = 200;
/** Output newer than this counts as "busy" in the UI. */
export const BUSY_WINDOW_MS = 4000;
/** Quiet for longer than this while running → the UI flags the session as probably waiting for you. */
export const WAITING_AFTER_MS = 30000;

export type Profile = {
  id: string;
  name: string;
  agent: AgentKind;
  /** Shell command line, e.g. "claude -r". Empty string = a plain login shell. */
  command: string;
  /** Shipped with TDZ (can be edited; cannot be deleted). */
  builtin: boolean;
  sort: number;
  /** The account its sessions start in unless another is chosen; null: none in particular. Forgotten when that account is removed. */
  account: string | null;
};
export type ProfileInput = { name: string; agent: AgentKind; command: string; account?: string | null };

export type Location = {
  id: string;
  /** Absolute path. */
  path: string;
  /** Path with the home directory shown as "~". */
  display: string;
  lastUsedAt: string;
  /** False when the folder no longer exists. */
  exists: boolean;
};

export type Settings = {
  /** How the app looks, on all of the person's devices (shared/themes.ts). Zen mode has themes of its own. */
  theme: ThemeId;
  /** Replace claude / codex / opencode with TDZ's stand-ins when launching. */
  fakeAgents: boolean;
  /** New sessions start inside tmux. On until the person turns it off; false as well, whatever they chose, while tmux cannot be used. See "tmux". */
  tmux: boolean;
  /** Let TDZ pass its hook settings to the CLIs at launch so they can say "I need you" (never edits the CLIs' own config files). */
  hooks: Record<CliName, boolean>;
  /** Which events notify the person (in the app, as browser notifications, and as push messages to subscribed devices). */
  notify: { needsInput: boolean; turnDone: boolean; exited: boolean };
  /** Whether this CLI is in the usage display, and is asked for it. See "Usage". */
  usage: Record<UsageCli, UsageChoice>;
  /** Send CLOCK_MESSAGE to a Claude Code session that stopped on its session limit, once that has reset. Off until the person turns it on. A
   *  session can have a choice of its own (Session.atLimit). See "The clock". */
  autoContinue: boolean;
  /** Move a Claude Code session that stopped on a usage limit to another account that has room, and send CLOCK_MESSAGE there. The same applies. */
  autoSwitch: boolean;
};

export type CreateSessionInput = {
  /** Either a profile… */
  profileId?: string;
  /** …or an ad-hoc command (with the agent kind for the mascot). */
  command?: string;
  agent?: AgentKind;
  /** Folder to start in. "~" and "~/x" are accepted. Must exist and be a directory. Required unless agentPath is given. */
  cwd?: string;
  /** Optional display name; the server makes one up otherwise ("claude · neon-market"). */
  name?: string;
  /** Initial terminal size, if the client knows it. */
  cols?: number;
  rows?: number;
  /** Start from an agent folder: it becomes the cwd, and the agent's saved profile/command is used unless profileId/command is given. */
  agentPath?: string;
  /** Make a new git worktree first and work there. Without agentPath: the worktree is of the repository containing cwd and becomes
   *  the session's folder (same sub-path inside it). With agentPath: `project` names the repository; the session still starts in the
   *  agent's folder and is told where the worktree is (see "Worktrees"). */
  worktree?: { branch: string; base?: string };
  /** With agentPath: the project folder this run is about (a git repository or not). Saved as the agent's usual project. */
  project?: string;
  /** The account to run in. It must be one of the CLI the command runs. Without it: the one the agent keeps, else the one the
   *  profile keeps, else the CLI's first. */
  account?: string;
};

export type DirListing = {
  /** The directory that was listed (absolute), or null if the typed path has no existing parent. */
  dir: string | null;
  display: string | null;
  /** Sub-directories whose name starts with the typed fragment; names only, hidden ones only if the fragment starts with ".". */
  entries: { name: string; path: string; display: string }[];
  /** True when the typed path itself is an existing directory. */
  exists: boolean;
  home: string;
};

export type ApiError = { error: string; reason?: string };

// REST (all under /api, all need the "X-TDZ: 1" header, JSON in and out):
//
//   GET    /api/health
//   GET    /api/sessions                 → Session[]            (newest first)
//   POST   /api/sessions                 CreateSessionInput → 201 Session
//   GET    /api/sessions/:id             → Session
//   PATCH  /api/sessions/:id             { name } → Session   (an empty name takes a typed one away)
//   POST   /api/sessions/:id/move        { before } → Session   puts a running session right above session `before`; null: below all the running ones
//   POST   /api/sessions/:id/stop        → Session   polite stop: hang-up, then terminate, then kill
//   POST   /api/sessions/:id/kill        → Session   kill now
//   POST   /api/sessions/:id/restart     → 201 Session   a NEW session with the same profile/command/cwd/account and typed name,
//                                                    in the old one's place (allowed only when the old one is not running)
//   PUT    /api/sessions/:id/clock       ClockInput → Session   (409 when TDZ cannot tell Claude Code's prompt there)
//   DELETE /api/sessions/:id/clock       → Session   nothing is sent, and not by itself either until the next reset
//   PATCH  /api/sessions/:id/limit       { autoSwitch?, autoContinue? } → Session   true or false, for this session alone. What the setting
//                                                    says as well makes it follow the setting again.
//   DELETE /api/sessions/:id             → 204       only when not running; removes its log too
//   GET    /api/profiles                 → Profile[]
//   POST   /api/profiles                 ProfileInput → 201 Profile
//   PATCH  /api/profiles/:id             Partial<ProfileInput> → Profile
//   DELETE /api/profiles/:id             → 204       (409 for builtin)
//   GET    /api/locations                → Location[]           (most recently used first)
//   DELETE /api/locations/:id            → 204       forgets it; never touches the folder
//   GET    /api/fs/dirs?path=<typed>     → DirListing           folder-name completion for the location box
//   GET    /api/settings                 → Settings
//   PATCH  /api/settings                 Partial<Settings> → Settings
//
// Errors: 4xx/5xx with ApiError. 404 unknown id, 400 bad input, 409 wrong state.

// ---- WebSocket: /ws/events --------------------------------------------------------------------
// Server → client only, JSON text frames. "sessions" is sent on connect and whenever anything in the list changes
// (status, name, viewers, size; lastOutputAt/lastLine/title at most about once a second per session),
// "usage" and "accounts" on connect and whenever anything in them changes (see "Usage" and "Accounts"), "settings" after a change.
export type EventsMessage = { t: "sessions"; sessions: Session[] } | { t: "usage"; usage: Usage } | { t: "accounts"; accounts: Account[] } | { t: "settings"; settings: Settings };

// ---- WebSocket: /ws/term/:sessionId -----------------------------------------------------------
// One socket per terminal on screen, or kept in the background by its page.
//  - Binary frames carry terminal bytes: server → client = output, client → server = input (keys, paste).
//  - Text frames carry JSON control messages (below).
// On connect the server sends a "snapshot" (the exact current screen incl. some scrollback, as a
// string of terminal escape sequences to write into a freshly reset terminal of the given size), and
// from then on live output. A snapshot may be sent again at any time (e.g. to resync a viewer that fell
// far behind): always reset the terminal and apply it. For a session that is no longer running it sends the final snapshot
// followed by "exit", and ignores input.
// Reconnecting is just connecting again: reset the terminal and apply the new snapshot.
//
// A page may keep the terminals of sessions it showed before, so that going back to one is instant. It says
// "background" when a terminal leaves the screen and "front" when it is shown again. In between the
// socket is not a viewer: it is not counted in Session.viewers, does not own the size, cannot change it
// ("resize" is ignored), and is sent no output. The server holds that back, up to a limit. On "front"
// it sends what was missed followed by "front", or, when that was too much or the size changed
// meanwhile, a snapshot instead of both. Input is accepted all the while. If the session ends in the
// background, the rest of its output and "exit" are sent right away. A new connection always begins in front.
export type TermServerMessage =
  /** `background`: this server knows the messages "background" and "front". Without it (an older server) do not send them. */
  | { t: "snapshot"; cols: number; rows: number; data: string; session: Session; background?: true }
  /** The terminal size changed. `yours` = this socket is the one that set it. Others must render at this size, not their own. */
  | { t: "resize"; cols: number; rows: number; yours: boolean }
  | { t: "exit"; exitCode: number | null; signal: string | null }
  /** Answer to a client "mark": every input frame sent before that mark has been handed to the session. */
  | { t: "marked"; id: number }
  /** Answer to a client "front": all that was missed in the background has been sent. `viewers` is Session.viewers by now, this one included. */
  | { t: "front"; viewers: number }
  | { t: "error"; message: string };

export type TermClientMessage =
  /** "Make the terminal this size." The most recent request wins for everyone. Send on attach when no one else
   *  is attached, when the user explicitly takes over the size on this device, and on local layout changes while
   *  owning the size. Typing alone does not claim the size. */
  | { t: "resize"; cols: number; rows: number }
  | { t: "ping" }
  /** Send after input frames to learn when they have reached the session (answered with "marked", same id).
   *  Not answered if the session has ended or the socket drops first — treat a missing answer as "not delivered". */
  | { t: "mark"; id: number }
  /** This terminal is no longer on screen, but is kept to be shown again (see above). */
  | { t: "background" }
  /** It is on screen again. Answered with "front" or a snapshot. */
  | { t: "front" };

export const MIN_COLS = 20;
export const MAX_COLS = 500;
export const MIN_ROWS = 5;
export const MAX_ROWS = 200;

/** Close codes the server uses on /ws sockets. */
export const WS_CLOSE_UNKNOWN_SESSION = 4404;
export const WS_CLOSE_REFUSED = 4403;

// =================================================================================================
// Agents and knowledge bases — discovered in place
//
// TDZ does NOT own the person's agent files. The person keeps them wherever they like — typically one
// repository ("agents") with a root AGENTS.md (CLAUDE.md linked to it), root skills, and one sub-folder
// per agent with its own instructions and sometimes skills, so that context cascades down the tree.
// TDZ is pointed at such folders ("agent roots"), finds what is there, shows and edits the files where
// they are, and starts sessions from those folders. TDZ itself stores only metadata (which roots, and
// per agent folder: launch profile, note, colour).
//
// Vocabulary
//   agent root     a folder the person registered (e.g. ~/agents). Listed as an agent itself.
//   agent          a folder at or below a root that directly holds instructions and/or skills.
//   instructions   files named like ContextSettings.instructionNames (AGENTS.md, CLAUDE.md, …) directly in a folder.
//   skill          a folder containing SKILL.md inside one of ContextSettings.skillDirs of a folder.
//   knowledge base a folder named like one of ContextSettings.kbDirs directly in a folder, or a folder registered on its own.
//   cascade        what an agent started in folder D gets: D's own context, then each folder above D.
//                  Walking up: every folder from D up to its agent root is looked at (gaps do not stop the walk);
//                  above the root the walk continues only while the next folder up has instructions or skills,
//                  and stops before the home directory (home itself is never a level). Finally each CLI's user-level ("global") instructions and skills.
//
// What TDZ may read or write ("in scope") — everything else is refused, whatever the browser asks for:
//   1. instruction files directly in a folder that is an agent root, below one, or on the walk-up chain above one;
//   2. anything inside a skill folder of such a folder;
//   3. anything inside a knowledge-base folder of such a folder, or inside a registered stand-alone knowledge base;
//   4. the CLIs' global instruction files and global skill folders (ContextSettings.clis).
// Symbolic links are followed (CLAUDE.md → AGENTS.md is the normal case) but the real file must be in scope too.
// Writing through a link changes the file it points to; the link stays a link. TDZ never overwrites on create,
// and "delete" moves things into <dataDir>/trash/<timestamp>/… .

/** Absolute path on the server machine. */
export type AbsPath = string;

export type ContextSettings = {
  /** File names that count as instructions, in order of preference. Default ["AGENTS.md", "CLAUDE.md"]. */
  instructionNames: string[];
  /** Folders (relative) that hold skills. Default ["skills", ".claude/skills", ".codex/skills", ".opencode/skill", ".agents/skills"]. */
  skillDirs: string[];
  /** Folder names that are knowledge bases. Default ["kb"]. */
  kbDirs: string[];
  /** How many levels below a root to look for agents. Default 5 (1–8). */
  scanDepth: number;
  /** Where each CLI keeps its user-level context ("~" allowed). */
  clis: Record<CliName, { instructions: string; skills: string }>;
};
export type CliName = "claude" | "codex" | "opencode";

export const DEFAULT_CONTEXT_SETTINGS: ContextSettings = {
  instructionNames: ["AGENTS.md", "CLAUDE.md"],
  skillDirs: ["skills", ".claude/skills", ".codex/skills", ".opencode/skill", ".agents/skills"],
  kbDirs: ["kb"],
  scanDepth: 5,
  clis: {
    claude: { instructions: "~/.claude/CLAUDE.md", skills: "~/.claude/skills" },
    codex: { instructions: "~/.codex/AGENTS.md", skills: "~/.codex/skills" },
    opencode: { instructions: "~/.config/opencode/AGENTS.md", skills: "~/.config/opencode/skill" },
  },
};

export type AgentRoot = {
  id: string;
  path: AbsPath;
  /** Path with the home directory as "~". */
  display: string;
  /** Name shown in the UI; the folder name unless the person set one. */
  label: string;
  exists: boolean;
  addedAt: string;
};

/** One instructions document in a folder, under all the names that lead to it. */
export type InstructionDoc = {
  /** The real file (links followed). */
  path: AbsPath;
  display: string;
  size: number;
  mtimeMs: number;
  /** Names in this folder that are this file: ["AGENTS.md", "CLAUDE.md"] when CLAUDE.md is a link to AGENTS.md. First = the real one. */
  names: string[];
  /** Instruction names missing in this folder that could be added as links to this file. */
  missingNames: string[];
  /** False when the real file is out of scope (a link leading elsewhere): shown, not editable. */
  editable: boolean;
};

export type Skill = {
  /** Folder name. */
  name: string;
  /** From SKILL.md front matter, if present. */
  description: string;
  /** The real skill folder. */
  dir: AbsPath;
  display: string;
  /** Which skills folder of the level it was found in, e.g. "skills" or ".claude/skills" (all of them when several lead to it). */
  via: string[];
  /** Other files in the folder (relative), excluding SKILL.md; at most 200. */
  files: string[];
  editable: boolean;
};

export type KbRef = { id: string; dir: AbsPath; display: string; docs: number };

export type ContextLevel = {
  dir: AbsPath;
  display: string;
  /** "agent" = the folder the cascade was asked for; "root" = a registered agent root; "parent" = another folder on the way up;
   *  "global" = a CLI's user level (then `cli` is set, and dir is that CLI's config folder). */
  kind: "agent" | "parent" | "root" | "global";
  cli?: CliName;
  instructions: InstructionDoc[];
  skills: Skill[];
  kb: KbRef | null;
  /** Instruction names in this folder that are links leading nowhere (the CLI gets nothing from them). */
  brokenLinks: { name: string; target: string }[];
  /** What POST /api/skills without `via` would make at this level: the skills folder it goes into, and the links made with it
   *  (only when this would be the level's first skills folder and the root reaches its own skills folder through such links,
   *  e.g. ".claude/skills" → "../skills"); [] otherwise. For global levels: the CLI's skills folder name and no links. */
  newSkill: { via: string; links: { name: string; target: string }[] };
};

/** Which instruction file names each CLI reads in a folder (first = preferred). Best knowledge, used only for hints in the UI
 *  ("codex does not read CLAUDE.md — add AGENTS.md as a link"). */
export const CLI_INSTRUCTION_NAMES: Record<CliName, string[]> = {
  claude: ["CLAUDE.md"],
  codex: ["AGENTS.md"],
  opencode: ["AGENTS.md", "CLAUDE.md"],
};

export type AgentSummary = {
  path: AbsPath;
  display: string;
  /** Folder name. */
  name: string;
  rootId: string;
  /** Path relative to its root, "" for the root itself; forward slashes. */
  relPath: string;
  /** 0 for the root. */
  depth: number;
  hasInstructions: boolean;
  skillCount: number;
  hasKb: boolean;
  // ---- TDZ's own metadata for this folder ----
  /** How to launch: a profile id, or an explicit command (profile wins). Both null = not chosen yet (the UI asks). */
  profileId: string | null;
  command: string | null;
  kind: AgentKind;
  note: string;
  /** Hex colour; assigned by the server until the person picks one. */
  color: string;
  /** Hidden from the list (still reachable). */
  hidden: boolean;
  /** Running/starting sessions started from this folder. */
  liveSessions: number;
  /** The project folder last used with this agent (TDZ's own metadata; see "Worktrees"). */
  project: AbsPath | null;
  /** The account its sessions start in unless another is chosen; null: the profile's, else the CLI's first. */
  account: string | null;
  /** How many MCP servers a session started here would get from its own CLI (enabled ones; a name defined at several levels
   *  counts once). For kinds other than claude/codex/opencode: distinct enabled names across the three CLIs. */
  mcpCount: number;
};

export type AgentDetail = AgentSummary & {
  /** MCP servers a session started in this folder would be given (see "MCP servers"). */
  mcp: McpServer[];
  /** The cascade, nearest first: the agent's folder, each folder above it, then one "global" level per CLI. Empty folders between
   *  the agent and its root are included (with empty lists) so the UI can show the chain honestly. */
  levels: ContextLevel[];
};

export type AgentMetaInput = {
  path: AbsPath;
  profileId?: string | null;
  command?: string | null;
  note?: string;
  color?: string;
  hidden?: boolean;
  /** Set or forget (null) the remembered project folder. */
  project?: string | null;
  /** Set or forget (null) the account its sessions start in. */
  account?: string | null;
};

export type NewAgentInput = {
  rootId: string;
  /** Folder to create, relative to the root (e.g. "neon" or "team/neon"). Each segment: letters, digits, ".", "-", "_"; not starting with ".". */
  relPath: string;
  /** Which instruction name to write (must be one of instructionNames); default: the name the root folder uses, else the first. */
  instructionName?: string;
  /** Other instruction names to add as links to it (e.g. ["CLAUDE.md"]). Default: mirror what the root does. */
  linkNames?: string[];
};

export type TextFile = {
  path: AbsPath;
  display: string;
  /** The real file when `path` is a link. */
  realPath: AbsPath;
  size: number;
  mtimeMs: number;
  missing?: boolean;
};

/** Present only while an earlier TDZ version's "zone" links still exist on this machine. */
export type LegacyZone = {
  /** Links TDZ made earlier (into ~/.claude etc. and project folders) that still exist. */
  links: { at: AbsPath; display: string; how: "linked" | "adopted" | "replaced" }[];
  /** Files in the old zone folder that are not untouched templates (the person's edits), for their information. */
  edited: { path: AbsPath; display: string }[];
  zonePath: AbsPath;
};
export type LegacyRestoreReport = { restored: string[]; removed: string[]; problems: { at: string; reason: string }[] };

// REST — agents (all under /api, "X-TDZ: 1", JSON). Paths are absolute and must be in scope (400 otherwise).
//
//   GET    /api/context/settings           → ContextSettings
//   PUT    /api/context/settings           ContextSettings → ContextSettings        (validated; stored in the database)
//   GET    /api/agent-roots                → AgentRoot[]
//   POST   /api/agent-roots                { path, label? } → 201 AgentRoot         (folder must exist; "~" accepted; not "/", not the home
//                                            directory itself, not TDZ's own folder; 409 if already registered or inside/above another root)
//   PATCH  /api/agent-roots/:id            { label } → AgentRoot
//   DELETE /api/agent-roots/:id            → 204      forgets the root; never touches files. The agents' metadata (launch, note, colour,
//                                            hidden) is kept by path and comes back if the folder is registered again.
//   GET    /api/agents                     → { roots: AgentRoot[]; agents: AgentSummary[] }   (a scan; the server may cache it for a few seconds)
//   GET    /api/agents/detail?path=<abs>   → AgentDetail    (any existing folder at or below a root)
//   PATCH  /api/agents/meta                AgentMetaInput → AgentSummary
//   POST   /api/agents                     NewAgentInput → 201 AgentDetail   (creates the folder and an instructions file from a short
//                                            template, plus the link names; 409 if the folder already has instructions)
//   POST   /api/agents/sessions            { path, profileId?, command?, account?, name?, cols?, rows? } → 201 Session
//                                            (cwd = path; uses the saved profile/command/account, or the ones given — which are then saved;
//                                             400 with a clear reason when none is known)
//   GET    /api/files?path=<abs>           → { file: TextFile; content: string }    text, ≤ 1 MB; 404 if missing
//   PUT    /api/files                      { path, content, expectedMtimeMs? } → TextFile   (409 if changed since; creates the file if
//                                            missing — only instruction names, files in skill folders, files in knowledge bases)
//   DELETE /api/files?path=<abs>           → 204      to the trash; not an agent's last instructions file via this call if it is
//                                            the target of links (remove the links first)
//   POST   /api/files/link                 { target: AbsPath, name } → 201 InstructionDoc   adds `name` next to `target` as a relative
//                                            link to it (e.g. CLAUDE.md → AGENTS.md); name must be an instruction name; 409 if it exists
//   POST   /api/skills                     { levelDir: AbsPath, via?: string, name, description? } → 201 Skill
//                                            (creates <levelDir>/<via>/<name>/SKILL.md from a template; via defaults to the skills folder
//                                             that level already uses, else the one its root uses, else skillDirs[0]; 409 if it exists.
//                                             When this makes the level's FIRST skills folder and the root reaches its own skills folder
//                                             under other names through links (e.g. .claude/skills → ../skills), the same relative links
//                                             are made at this level too, so the CLIs that find the root's skills find these.)
//   DELETE /api/skills?dir=<abs>           → 204      whole skill folder to the trash
//   POST   /api/skills/copy                { from: AbsPath (skill dir), toLevelDir: AbsPath, via?: string } → 201 Skill
//   GET    /api/legacy-zone                → LegacyZone | null
//   POST   /api/legacy-zone/restore        { removeAnyway?: AbsPath[] } → LegacyRestoreReport   removes every link the old zone made and
//                                            puts back what it displaced (adopted files are copied back as real files; replaced ones come
//                                            back from the backup). A link whose backup is gone is left in place and reported, unless its
//                                            path is listed in removeAnyway (then the link is removed; its text stays in the old zone folder).
//
// Session: agentPath / agentName (see above). CreateSessionInput.agentPath as described there.

// ---- Knowledge bases ("Archive") ----------------------------------------------------------------
// A knowledge base is a folder of documents (.md, .html, .txt, plus images they use). They are found in place:
// the kbDirs folder of every agent root and agent (cascade levels), plus folders registered on their own.

export type KbSource = {
  id: string;
  dir: AbsPath;
  display: string;
  label: string;
  /** "root" = an agent root's knowledge base, "agent" = an agent folder's, "standalone" = registered on its own. */
  scope: "root" | "agent" | "standalone";
  /** The agent folder (or root) it belongs to, when not standalone. */
  owner: AbsPath | null;
  ownerName: string | null;
  docs: number;
  /** Newest document change, unix ms; 0 when empty. */
  updatedMs: number;
};

/** "text" also covers .json, .yaml/.yml, .toml, .csv and .log — shown as plain text, not editable (only .md/.html/.txt are). */
export type KbDocKind = "markdown" | "html" | "text" | "image" | "other";

export type KbEntry = {
  /** Path inside the knowledge base, forward slashes. */
  path: string;
  kind: KbDocKind;
  /** Front-matter title, first heading, <title>, or the file name. */
  title: string;
  /** Front-matter tags, if any. */
  tags: string[];
  size: number;
  mtimeMs: number;
};

export type KbHit = {
  sourceId: string;
  sourceLabel: string;
  path: string;
  title: string;
  /** Plain text around the first match, at most ~240 chars. */
  snippet: string;
  /** [start, end) character ranges of matches inside `snippet`. */
  marks: [number, number][];
};

// REST — knowledge bases:
//
//   GET    /api/kb/sources                 → KbSource[]
//   POST   /api/kb/sources                 { path, label? } → 201 KbSource     registers a stand-alone folder (must exist)
//   DELETE /api/kb/sources/:id             → 204     stand-alone ones only; forgets it, never touches files
//   POST   /api/kb/create                  { levelDir: AbsPath } → 201 KbSource   makes the kbDirs[0] folder in an agent/root folder
//   GET    /api/kb/:id/entries             → KbEntry[]       every document, sorted by path (folders are implied by the paths); ≤ 5000
//   GET    /api/kb/:id/doc?path=<rel>      → { entry: KbEntry; content: string }    markdown/html/text only, ≤ 1 MB
//   PUT    /api/kb/:id/doc                 { path, content, expectedMtimeMs? } → KbEntry   create or save (.md/.html/.txt; 409 on conflict)
//   DELETE /api/kb/:id/doc?path=<rel>      → 204     to the trash
//   POST   /api/kb/:id/move                { from, to } → KbEntry     rename/move inside the same knowledge base; 409 if `to` exists
//   GET    /api/kb/search?q=<text>&source=<id?>  → KbHit[]   (≤ 50; all sources unless one is given; words are ANDed, case-insensitive;
//                                            results reflect the files on disk within a few seconds of a change made by anyone)
//
// Raw files, for viewing exactly what is on disk (images in documents, HTML pages, downloads):
//   GET    /kb/:id/<path>                  any file of the knowledge base, with the right content type, served SANDBOXED:
//                                          "Content-Security-Policy: sandbox allow-scripts allow-popups allow-forms; frame-ancestors 'self'" —
//                                          a page an agent wrote can run its own scripts but has no access to TDZ's API or origin.
//                                          Same host checks as the rest of the app. No directory listings.

// =================================================================================================
// Signals — "the agent needs you"
//
// Two sources feed Session.attention:
//  1. HOOKS. When Settings.hooks[cli] is on, TDZ passes hook settings to the CLI on its command line at launch (it never edits the
//     person's config files): claude gets "--settings <file in the session's data folder>" with Notification, Stop, StopFailure,
//     UserPromptSubmit and SessionStart hooks; codex
//     gets "-c notify=[…]". Each hook runs <repo>/bin/tdz-signal, which posts to the server. opencode has no launch-time hook, so it
//     relies on source 2. Any script or agent can also call it by hand:  "$TDZ_SIGNAL" needs-input "waiting for review"
//     (the session's environment has TDZ_URL, TDZ_SESSION_ID, TDZ_SIGNAL_TOKEN and TDZ_SIGNAL, the path of the signal program:
//      "$TDZ_SIGNAL" needs-input "message").
//  2. THE SCREEN. The session host watches the bottom of the screen for the CLIs' question wordings (the same list the compose bar's
//     dialog guard uses: shared/asking.ts) and reports it; this covers every CLI, hooks or not.
// Attention is cleared when the person sends input to the session, when a "clear" signal arrives, or (for "screen") when the
// wording is gone. Not by mere output: a status-line clock or an idle animation prints too.
//
//   POST /api/signal   { sessionId, token, kind: "needs-input" | "turn-done" | "limit" | "clear" | "session", message?, claude? }  → 204
//        Called by bin/tdz-signal from the server machine itself (needs "X-TDZ: 1"; the token is the session's own secret, so one
//        session cannot speak for another). Unknown session or wrong token → 403.
//        `claude`: what a hook of Claude Code said about its conversation: { event, id, file?, source?, tasks? }. The id changes with
//        /clear and /resume, so the latest word counts; anything that is not an id in Claude's form is ignored. It is what "Switching"
//        opens again. Kind "session" (the SessionStart hook) says only that, and nothing about attention.
//
// Telling the person (Settings.notify chooses which events): the app shows NEEDS YOU on the session everywhere and counts it in the
// tab title; a browser notification while the tab is in the background (after permission); and Web Push to every subscribed device —
// on an iPhone that means TDZ added to the Home Screen, opened over https. Push messages carry the session name and the message.
//
//   GET    /api/push                 → PushInfo
//   POST   /api/push/subscriptions   { subscription: <PushSubscription JSON>, label? } → 201 PushDevice
//   DELETE /api/push/subscriptions/:id → 204
//   POST   /api/push/test            { id? } → 204      sends a test message to one device or all
//
// The service worker (/sw.js) only receives pushes and opens the right session when a notification is tapped; it caches nothing.

export type PushDevice = { id: string; label: string; createdAt: string; lastOkAt: string | null; lastError: string | null };
export type PushInfo = {
  /** VAPID public key (base64url) for PushManager.subscribe. */
  publicKey: string;
  devices: PushDevice[];
};

// =================================================================================================
// MCP servers an agent has access to (read-only)
//
// TDZ reads the CLIs' MCP configuration to SHOW which servers a session started in an agent's folder would get. It never returns
// these files and never shows secrets: environment and header VALUES are dropped (names kept), URLs lose credentials and query strings.
// Where it looks (best knowledge; a table in server/src/context/mcp.ts, easy to correct):
//   claude    <folder and each folder above it up to the repository root>/.mcp.json (project), ~/.claude.json → mcpServers (user) and
//             → projects["<folder>"].mcpServers (local)
//   codex     ~/.codex/config.toml → [mcp_servers.<name>] (user)
//   opencode  opencode.json / opencode.jsonc in the folder and above it (project), ~/.config/opencode/opencode.json(c) (user) → "mcp"

export type McpServer = {
  name: string;
  cli: CliName;
  transport: "stdio" | "http" | "sse" | "unknown";
  /** The command line (stdio) or the URL (http/sse), with secrets removed as described above. */
  summary: string;
  /** Names of environment variables / headers it is given. */
  secretNames: string[];
  /** "project" = from a file in the folder chain, "user" = the CLI's global config, "local" = the CLI's per-folder private config. */
  scope: "project" | "user" | "local";
  /** The file it is defined in. */
  source: AbsPath;
  sourceDisplay: string;
  /** False when the config marks it disabled. */
  enabled: boolean;
};
//   AgentDetail gains:   mcp: McpServer[]    — everything a session started in that folder would be given, all three CLIs, nearest
//                                              definition first; a problem reading a file is reported as a server named "(unreadable)"
//                                              with the reason in `summary` and enabled:false.
//   GET /api/agents/mcp?path=<abs>  → McpServer[]   (the same list on its own; path must be a folder at or below an agent root)

// =================================================================================================
// Worktrees
//
// "Start this in a fresh worktree" = run  git worktree add -b <branch> <path> [<base>]  in the repository and work in <path>, so
// several agents can work on one repository without stepping on each other.
//  - New worktrees go next to the repository: <parent of the main checkout>/<repo name>.worktrees/<branch with "/" → "-">
//    (Settings of the pattern can come later). TDZ never deletes a worktree with uncommitted changes or live sessions unless asked
//    with force, and never deletes branches.
//  - Plain session (CreateSessionInput.cwd + worktree): the session's folder is the matching sub-folder inside the new worktree.
//  - Agent session (agentPath + project [+ worktree]): the session starts in the agent's folder as always (that is where its context
//    cascade comes from) and is told where to work: the environment has TDZ_PROJECT (the project folder, or the new worktree when one
//    was made), and a profile command may contain the placeholder {project}, which is replaced by a reference to that variable
//    ("$TDZ_PROJECT" — never the path text itself), e.g. a profile "claude --add-dir {project}".

export type GitInfo = {
  /** Top folder of this checkout (a linked worktree's own top folder when inside one). */
  root: AbsPath;
  /** The main checkout the worktrees belong to. */
  mainRoot: AbsPath;
  repoName: string;
  branch: string | null;
  head: string;
  dirty: boolean;
  /** True when `root` is a linked worktree rather than the main checkout. */
  worktree: boolean;
};

export type Worktree = {
  path: AbsPath;
  display: string;
  branch: string | null;
  head: string;
  dirty: boolean;
  main: boolean;
  locked: boolean;
  /** Live sessions whose folder is inside it (or whose TDZ_PROJECT is it). */
  liveSessions: number;
};

//   GET    /api/git/info?dir=<abs>        → GitInfo | null         (null: not in a repository; 400: no such folder)
//   GET    /api/git/worktrees?dir=<abs>   → Worktree[]             (of the repository containing dir; main checkout first)
//   GET    /api/git/branches?dir=<abs>    → { current: string | null; branches: string[] }   (local branches, most recent first, ≤ 200)
//   POST   /api/git/worktrees             { dir, branch, base? } → 201 Worktree   (branch must not exist yet; base defaults to HEAD;
//                                            400 for an invalid branch name, 409 if the branch or the folder exists)
//   DELETE /api/git/worktrees?path=<abs>&force=<0|1> → 204   (409 when dirty or in use, unless force=1; never the main checkout)
//   AgentSummary gains:  project: AbsPath | null   — the project folder last used with this agent (TDZ's own metadata)
//   POST /api/agents/sessions also accepts { project?, worktree? } as in CreateSessionInput.

// =================================================================================================
// tmux
//
// Two things: (1) see the tmux sessions that exist on the machine and attach to them from the browser; (2) start TDZ's own
// sessions inside tmux (Settings.tmux, on by default), so they can also be reached with "tmux attach" from any terminal and
// outlive even the session host.
//  - A TDZ session attached to tmux is an ordinary TDZ session whose terminal runs a tmux CLIENT (Session.tmux set).
//  - role "attach" (an existing tmux session): STOP/KILL in TDZ only detach — the tmux session lives on. Ending the tmux session
//    itself is the separate, confirmed action POST /api/tmux/kill. A detached attach-session is not kept: it leaves TDZ's list
//    (the tmux session is still in the TMUX list to attach again).
//  - role "launch" (Settings.tmux was on at start): the command runs in a new tmux session named tdz-<session id>, started
//    from the session's folder (nothing a person can name is handed to tmux's own parser — a private run script carries it);
//    the TDZ session IS that tmux session: it counts as running for as long as the tmux session exists. If its client goes away
//    (someone detached it, the host died) TDZ attaches a new client to the SAME TDZ session (same id, same card, attention kept) —
//    at once, or when it next learns of it (server start, someone opening the session). STOP ends the tmux session (that is the
//    agent). The command's exit code and its last screen are recovered through a small wrapper inside the pane; if they cannot
//    be, the session ends as "done" without a code.
//  - tmux's own status line is not the agent talking: the rows it occupies are left out of lastLine, the quiet/busy clock and the
//    question watching (HostMeta.chrome tells the host which rows).
//  - tmux is looked for through the person's login shell PATH (as sessions are). No tmux → status.available false,
//    Settings.tmux reads false and cannot be turned on, sessions start without it, everything else works the same.

export type TmuxStatus = {
  available: boolean;
  version: string | null;
  path: string | null;
  reason: string | null;
  /** The person's tmux prefix key as tmux prints it ("C-b", "C-a", "C-Space"; from `tmux show-options -gv prefix`); null when
   *  unknown. The phone key bar's tmux keys send this prefix. */
  prefix: string | null;
};

export type TmuxSession = {
  name: string;
  windows: number;
  /** tmux clients attached right now (from anywhere). */
  clients: number;
  createdAt: string;
  activityAt: string;
  /** Folder and running command of its active pane. For a session TDZ started: the TDZ session's own command. */
  cwd: string;
  command: string;
  /** The running TDZ session whose terminal is attached to it, if any. */
  sessionId: string | null;
  /** True when TDZ created it (its name starts with "tdz-"). */
  byTdz: boolean;
};

/** The pane a session's tmux client shows right now. A client's own screen has none of what scrolled off, nor how the program in the pane takes a paste. */
export type TmuxPane = {
  /** Plain text: what scrolled off, then what is visible. A line tmux wrapped is one line. */
  text: string;
  /** The program in the pane asked for bracketed paste. null: this tmux cannot say. (A tmux client itself always asks for it.) */
  bracketedPaste: boolean | null;
};

/** The most lines of history GET /api/tmux/pane hands over (as many as the browser's own terminal keeps). */
export const PANE_HISTORY_MAX = 5000;

/** Where a pane's text is on the screen of a session's tmux client, in cells from the top left corner. */
export type PaneBox = { left: number; top: number; width: number; height: number };
/** The panes on that screen right now (of a zoomed window only the one). The lines between them and tmux's status line are in none. */
export type TmuxLayout = { panes: PaneBox[] };

//   GET  /api/tmux          → { status: TmuxStatus; sessions: TmuxSession[] }
//   GET  /api/tmux/pane?session=<TDZ session id>&lines=<0 to PANE_HISTORY_MAX, the default>  → TmuxPane
//                                               (409 when the session is not a running tmux client)
//   GET  /api/tmux/layout?session=<TDZ session id>  → TmuxLayout   (409 as above)
//   POST /api/tmux/attach   { name, cols?, rows? } → 201 Session   (or 200 with the already-running TDZ session attached to it)
//   POST /api/tmux/kill     { name } → 204      ends the tmux session itself (and with it any TDZ session attached to it)

// =================================================================================================
// Usage: how much of its limits each account has used
//
// The server asks the CLIs themselves and never touches a login: "claude -p /usage" and "codex app-server"
// (account/rateLimits/read), each a short-lived process that uses no tokens. One at a time, at low priority, and never
// while no page is connected to /ws/events. With one connected: every 10 minutes, after an agent's turn when the reading is
// over 5 minutes old (the account that session runs in), when the panel is opened and it is over 2, and when a limit has reset.
// Right after a sign-in its account is read, page or no page; so is the account of a session that stopped on its limit ("The clock").
// After a failure the pauses grow.
// What a CLI prints is not kept or logged; only the cleaned reading below is stored, the last one per account.
// With the stand-in agents on, the stand-ins are asked and the numbers are made up (Usage.fake).

export type UsageCli = Exclude<CliName, "opencode">;

/** "auto": only while it is in use, which is when a session with it was started in the last 30 days (also one that was removed
 *  since) or still runs, or when it has an account the person added. Sessions of the stand-ins count only while those are on. A CLI that is not shown is never run for this. */
export type UsageChoice = "auto" | "always" | "never";

export type UsageLimit = {
  /** What it limits, in words made from the CLI's own: "Session", "Week, all models", "5 hours". */
  name: string;
  /** Used, 0-100; null when the CLI did not say. Out of date as soon as resetsAt has passed. */
  percent: number | null;
  resetsAt: string | null;
  /** The CLI's own judgment; null when it gives none. */
  severity: "normal" | "warning" | "critical" | null;
  /** The CLI marks it as the one to show when there is room for one. */
  active: boolean;
};

export type UsageCredits =
  /** Paid use beyond the limits in this billing period, in the currency's minor unit (cents). `cap` null: none was reported. */
  | { kind: "spent"; amount: number; cap: number | null; currency: string }
  /** What is left to use; `amount` as the CLI writes it. */
  | { kind: "left"; amount: string | null; unlimited: boolean };

export type UsageReading = {
  /** When it was read. */
  at: string;
  plan: string | null;
  /** In the CLI's order. Empty: it reported none. */
  limits: UsageLimit[];
  credits: UsageCredits | null;
};

export type UsageProblem = {
  /** "no-limits": signed in in a way that has none to show (an API key). "failed": anything else; the last reading is kept. */
  kind: "not-found" | "signed-out" | "no-limits" | "failed";
  /** For "failed": what happened, in words that follow the CLI's name ("did not answer within 25 s"). */
  detail: string | null;
};

export type UsageAccount = {
  /** As in Account, like the next three. */
  id: string;
  cli: UsageCli;
  name: string;
  color: string | null;
  /** The last good reading; null when there is none. */
  reading: UsageReading | null;
  /** Why the latest try gave no reading; null when it did, or when nothing was tried yet. */
  problem: UsageProblem | null;
  /** It is being read, or next in line. */
  checking: boolean;
};

/** In the order of the accounts list. Accounts of a CLI that is not shown (Settings.usage) are left out. */
export type Usage = { fake: boolean; accounts: UsageAccount[] };

//   GET    /api/usage                → Usage
//   POST   /api/usage/read           { refresh?: boolean } → Usage     the panel was opened: reads what is over 2 minutes old.
//                                      With refresh: reads every account now. Answers at once (`checking`); the readings follow
//                                      on /ws/events.

// =================================================================================================
// The clock: a message that goes to a session later
//
// Claude Code stops when a usage limit is used up, and since 2.1.234 mostly waits for the reset by itself and continues. It does
// not when that was turned off or canceled, for a weekly limit, after three times, or when the computer slept through the reset.
// TDZ fills in there, and never sends while Claude Code is waiting itself.
//
// Noticing: Claude Code's StopFailure hook says so (kind "limit", see "Signals"); in a session without that hook (started before
// TDZ passed it, or with the hooks off) the message on its screen does, if the account's usage says the same. When the limit
// resets comes from the usage of the session's own account, never from the message.
// By itself (Settings.autoContinue) TDZ only answers for the session limit: CLOCK_MESSAGE, a minute after the reset, once per reset
// and session. When the limit is back right after that, it does not try again. For any other limit only the reset is shown.
// By hand a message can be set for any Claude Code session, also for one in a tmux session TDZ is merely attached to.
//
// Sending: only when the screen shows Claude Code's own input box, empty, with no question, menu or work in sight and no output
// for some seconds; for an automatic one the limit's message must still be the latest thing above it. Before that the account
// is read again, and nothing goes out while its limit is used up. The message is pasted, read back off the screen, and only
// then is Enter pressed. In tmux it goes to the one pane that was meant when it was set. Sessions of one account go one by one.
// Whatever cannot be told for sure is not sent: the clock then says "unsent" and why. A question is never answered, also one TDZ has
// never seen: what is looked for is the empty input box, not the question.
// A limit that is still used up after its reset is read again for half an hour; a new reset is waited for.
// A time that passed while the server was down or the machine slept: up to CLOCK_LATE_MS later it is still sent, after that not.
// Typing into the session takes the clock off, and so do a prompt sent elsewhere and the session's end.
//
// Another account ("Switching"): nothing is sent or noticed while a switch waits or is under way. In the other account only a message
// set by hand for a time of day stays; everything about the old account's limits is forgotten.
//
// Switching by itself (Settings.autoSwitch): when a session stops on its session limit or the weekly one for all models, the other Claude
// accounts are read, and it is moved to the one with the most room: signed in, and every limit under ROOM_PERCENT. There CLOCK_MESSAGE
// is sent as soon as the empty input box is on the screen. If Claude Code asks something first the session "needs you", and for some
// minutes the message still goes out once that is answered. With no room anywhere the session stays and the rules above hold; should
// another account reset earlier than its own, it is moved then. That Claude Code waits by itself does not matter.
// It is not moved while it has something running in the background that would end (SessionClock.stays), or when that cannot be told, nor
// with text in its input box, nor while a message set by hand waits. One reset of one account moves a session once at most; when the new
// account stops it right away, nothing more happens until one of the two has reset. It does not go back by itself. Several sessions
// go one after the other, with the accounts read again in between.
//
// In server/src/clock: notice.ts tells that a session stopped on its limit, messenger.ts judges the prompt and types, room.ts chooses an
// account, index.ts waits, moves and sends.

export const CLOCK_MESSAGE = "continue working";
export const CLOCK_MESSAGE_MAX = 300;
export const CLOCK_LATE_MS = 30 * 60_000;
/** A message for a reset goes out this long after it. */
export const CLOCK_AFTER_RESET_MS = 60_000;
/** An account with any limit used up to this much is not one to move a session to. */
export const ROOM_PERCENT = 95;

export type SessionClock = {
  /** "set": `message` goes out at `at`.
   *  "claude": Claude Code itself waits for the reset and will continue. With `auto` TDZ steps in some minutes after it if that did not happen.
   *  "limit": it stopped on a limit and nothing will be sent.
   *  "unsent": it was to go out at `at` and did not; `reason` says why. */
  state: "set" | "claude" | "limit" | "unsent";
  /** For a session that will be moved first: when that is tried. Then nothing may come of it. */
  at: string | null;
  message: string;
  /** TDZ set it, not the person. */
  auto: boolean;
  /** The limit it stopped on, or that a message set by hand waits for. */
  limit: ClockLimit | null;
  reason: ClockReason | null;
  /** It was not moved to another account by itself, because that would end what it has running in the background. */
  stays: boolean;
};

/** `name` as in UsageLimit; resetsAt null: not known. `session`: it is the session limit, which resets after hours and not days. */
export type ClockLimit = { name: string; resetsAt: string | null; session: boolean };

export type ClockReason =
  /** It was asking something, or showed a menu. */
  | "asking"
  /** There was text in its input box. */
  | "typed"
  | "working"
  /** TDZ could not tell its input box for sure. */
  | "unclear"
  /** The time passed more than CLOCK_LATE_MS ago, unnoticed. */
  | "missed"
  /** The limit was still used up. */
  | "limit"
  /** Whether the limit has reset could not be found out. */
  | "unread"
  /** The text was pasted, but did not show up as it should, or stayed: it may be in the input box. */
  | "unconfirmed"
  /** state "limit": it came back right after TDZ had sent its message. */
  | "again";

/** When, and optionally what (CLOCK_MESSAGE otherwise). One line that begins with a letter or a digit: "/", "!" and the like mean something to the CLI.
 *  `atReset`: CLOCK_AFTER_RESET_MS after the limit of its account resets (400 when that is not known). */
export type ClockInput = { at?: string; afterMs?: number; atReset?: true; message?: string };

// =================================================================================================
// Accounts: more than one sign-in for a CLI
//
// A CLI keeps one sign-in per config folder (CLAUDE_CONFIG_DIR, CODEX_HOME). An account is a name for such a folder. Each CLI
// has a first one, made by TDZ: the sign-in the person already has, with `folder` null, which means TDZ sets no variable at all. For an
// added one TDZ makes a folder of its own in the home directory, and sets the variable at the start of the command of a session or
// a usage reading, after the person's shell files have run. Only Claude Code accounts can be added so far.
//
// TDZ never reads, copies or stores a login: signing in is the CLI's own command, in a session (Session.signIn). It writes only in
// folders it made, and never in the first account's.
//
// A shared account uses the first one's settings, skills, commands, agents, rules, conversations and file history through links
// in its folder; its CLAUDE.md imports the first one's, and its plugins are the first one's. What the first one does not have yet is
// linked when a later session starts and it is there. The sign-in, MCP servers added by the person, trusted folders
// and the prompt history are each account's own.
//
// The pages about global instructions, skills and MCP servers, and the check for a notify program in codex's config, are about the
// first accounts only.

export type Account = {
  /** "claude" and "codex" for the first ones. */
  id: string;
  cli: UsageCli;
  name: string;
  /** Hex color of its mark; null: the CLI's own color. */
  color: string | null;
  /** Its config folder; null for the CLI's first account. */
  folder: AbsPath | null;
  /** `folder` with the home directory as "~". */
  display: string | null;
  /** Settings, skills, history and so on are the first account's. */
  shared: boolean;
};

// Switching: a running Claude session goes on in another account
//
// Claude Code reads its account at its start, so TDZ closes it and opens it again: the same command with "--resume" and the
// id of its own conversation, with the other account's variables. Only that one session is touched. No sign-in is run, no
// other session hears of it, and where new sessions start stays as it was. The TDZ session is the same one before and after: id,
// name, folder, place in the list, tmux session, attached pages (they get a new snapshot). `status` stays "running" meanwhile.
//
// What makes it possible: the hooks tell TDZ which conversation Claude is in (see "Signals"), and both accounts share their
// conversations. While a turn is running it can wait for the turn's end; the waiting is the server's and outlives a restart,
// and so does a switch that was under way.

export type AccountSwitch = {
  /** Account ids. */
  from: string;
  to: string;
  /** "waiting": for the turn to end. "switching": Claude is being closed and opened again; what is typed is dropped. "opened": it runs
   *  in `to` by now, and nobody has said anything there yet. "failed": see `reason`. If the session has ended, it can be opened again in
   *  `from` (POST …/switch/back); if it is running, nothing was changed. */
  phase: "waiting" | "switching" | "opened" | "failed";
  at: string;
  /** For "failed": what happened, as a sentence. */
  reason: string | null;
};

/** What a switch of this session would meet, asked when the person is about to choose. */
export type SwitchCheck = {
  /** Why it cannot be switched at all, as a sentence; null when it can. */
  problem: string | null;
  /** Claude is in the middle of a turn, as far as TDZ can tell. */
  working: boolean;
  /** What Claude said was running in the background when its last turn ended ("npm run dev", "subagent: review"). Null: it has not said, which
   *  does not mean that there is nothing. */
  background: string[] | null;
  /** Nothing has been said in it yet: it starts afresh in the other account. */
  fresh: boolean;
  /** The other Claude Code accounts, in their order; `problem`: why it cannot go to this one. */
  accounts: { id: string; problem: string | null }[];
};

//   GET    /api/sessions/:id/switch       → SwitchCheck
//   POST   /api/sessions/:id/switch       { account, when: "turn-end" | "now" } → Session     "turn-end" waits only if a turn is running. Answers at
//                                            once; the rest follows on /ws/events. Asked again for the same account it changes nothing, except
//                                            that "now" ends the waiting. 409 with the reason when it cannot be done.
//   DELETE /api/sessions/:id/switch       → Session     stops waiting, or puts away what "opened" and "failed" say; 409 while "switching"
//   POST   /api/sessions/:id/switch/back  → Session     after "failed", when the session has ended: opens it again in the account it came from

/** What adding an account would do, to show beforehand. */
export type AccountPlan = {
  /** The folder it would get, with the home directory as "~". */
  display: string;
  /** What would be shared, as the names in the first account's folder: "settings.json", "skills", "plugins". */
  shares: string[];
};

export const ACCOUNT_NAME_MAX = 40;

//   GET    /api/accounts                 → Account[]       per CLI in the order they were added, the first one first
//   GET    /api/accounts/plan?name=<n>   → AccountPlan     for a Claude Code account of that name; touches nothing
//   POST   /api/accounts                 { cli: "claude", name, share } → 201 Account     makes its folder; signing in is the next step
//   PATCH  /api/accounts/:id             { name } → Account     (its folder keeps its name)
//   DELETE /api/accounts/:id             → 204       forgets it and leaves its folder; 409 for a first one, or while a session runs in it
//   POST   /api/accounts/:id/sign-in     → 201 Session     a session that runs the CLI's own sign-in, or the one that already does
//                                            (409 for Codex: TDZ does not start its sign-in)
