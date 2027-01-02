// Session records. The session manager keeps the live copy in memory; this is what survives a restart.
import type { AgentKind, AtLimitChoice, Session, SessionStatus } from "../../../shared/api.ts";
import { isConversation, isStoredSwitch, readStored } from "../sessions/conversation.ts";
import type { Conversation, StoredSwitch } from "../sessions/conversation.ts";
import { transaction } from "./database.ts";
import type { Db } from "./database.ts";

/**
 * A session as stored: the public fields — minus what only exists while the server runs (the viewer
 * count, the agent's "I need you") or is told from its command (signIn) — plus what the server needs to manage it and to start it again.
 */
export type SessionRecord = Omit<Session, "viewers" | "attention" | "clock" | "moved" | "signIn" | "switching"> & {
  /** The name TDZ made up for it at its start. `name` is this one as long as `named` is false; a shell that went elsewhere is shown by another (see madeNow in sessions/manager.ts). */
  madeName: string;
  /** From 2: shown behind a made-up name, because another live session had the same one (see giveNumber in sessions/manager.ts). */
  number: number;
  /** The command as asked for: before the project placeholder, fake-agent substitution and hooks. A restart resolves it again. */
  originalCommand: string;
  /** Unix socket its host listens on. */
  socketPath: string;
  /** The secret the session signals with; "" for sessions from before signals existed. */
  signalToken: string;
  /** The conversation Claude is in, by its own word; null for other agents and until it has said so. */
  conversation: Conversation | null;
  /** A move to another account that is not over, or not put away yet. */
  switching: StoredSwitch | null;
};

type Row = {
  id: string; name: string; agent: string; command: string; original_command: string; profile_id: string | null; cwd: string;
  status: string; exit_code: number | null; signal: string | null; created_at: string; exited_at: string | null;
  last_output_at: string | null; last_line: string; cols: number; rows: number; fake: number; socket_path: string;
  agent_name: string | null; agent_path: string | null;
  project: string | null; git: string | null; tmux_name: string | null; tmux_role: string | null; signal_token: string;
  named: number; made_name: string; number: number; title: string | null; folder: string | null; account: string | null; conversation: string | null; switching: string | null; at_limit: string | null; place: number;
};

const flagOf = (value: unknown) => (typeof value === "boolean" ? value : null);
function parseAtLimit(text: string | null): AtLimitChoice {
  const stored = readStored<Record<string, unknown>>(text, () => true);
  return { autoSwitch: flagOf(stored?.autoSwitch), autoContinue: flagOf(stored?.autoContinue) };
}

/** The stored git facts, or null when there are none — or when what is stored is not what this version writes. */
function parseGit(text: string | null): Session["git"] {
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as Record<string, unknown> | null;
    if (!value || typeof value !== "object") return null;
    const branch = typeof value.branch === "string" ? value.branch : null;
    return { branch, dirty: value.dirty === true, worktree: value.worktree === true };
  } catch {
    return null;
  }
}

const toRecord = (row: Row): SessionRecord => ({
  id: row.id,
  name: row.name,
  named: row.named === 1,
  madeName: row.made_name || row.name,
  number: row.number,
  title: row.title,
  folder: row.folder,
  agent: row.agent as AgentKind,
  command: row.command,
  originalCommand: row.original_command,
  profileId: row.profile_id,
  cwd: row.cwd,
  status: row.status as SessionStatus,
  exitCode: row.exit_code,
  signal: row.signal,
  createdAt: row.created_at,
  exitedAt: row.exited_at,
  place: row.place,
  lastOutputAt: row.last_output_at,
  lastLine: row.last_line,
  cols: row.cols,
  rows: row.rows,
  fake: row.fake === 1,
  agentPath: row.agent_path,
  agentName: row.agent_name,
  git: parseGit(row.git),
  tmux: row.tmux_name !== null && (row.tmux_role === "attach" || row.tmux_role === "launch") ? { name: row.tmux_name, role: row.tmux_role } : null,
  socketPath: row.socket_path,
  project: row.project,
  signalToken: row.signal_token,
  account: row.account,
  conversation: readStored<Conversation>(row.conversation, isConversation),
  switching: readStored<StoredSwitch>(row.switching, isStoredSwitch),
  atLimit: parseAtLimit(row.at_limit),
});

/** The row of the settings table with what removed sessions leave behind: when one with each agent was last started. */
const REMOVED_KEY = "removedStarts";
const startsKey = (agent: AgentKind, fake: boolean) => (fake ? `fake-${agent}` : agent);

export type SessionStore = ReturnType<typeof createSessionStore>;

export function createSessionStore(db: Db) {
  const insert = db.prepare(`INSERT INTO sessions
    (id, name, agent, command, original_command, profile_id, cwd, status, exit_code, signal, created_at, exited_at, last_output_at, last_line, cols, rows, fake, socket_path,
     agent_name, agent_path, project, git, tmux_name, tmux_role, signal_token, named, made_name, number, title, folder, account, conversation, switching, at_limit, place)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  // The fields that change during a session's life; the rest is fixed at creation.
  // (tmux_name: what its tmux session is called follows a rename there; the role never changes.
  // command and account: only moving it to another account changes them. Its place has a statement of its own.)
  const update = db.prepare(`UPDATE sessions SET name = ?, profile_id = ?, status = ?, exit_code = ?, signal = ?, exited_at = ?,
    last_output_at = ?, last_line = ?, cols = ?, rows = ?, git = ?, tmux_name = ?, named = ?, number = ?, title = ?, folder = ?, command = ?, account = ?, conversation = ?, switching = ?, at_limit = ? WHERE id = ?`);
  const updatePlace = db.prepare("UPDATE sessions SET place = ? WHERE id = ?");
  const readRemoved = db.prepare("SELECT value FROM settings WHERE key = ?");
  const writeRemoved = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  function removedStarts(): Record<string, unknown> {
    const row = readRemoved.get(REMOVED_KEY) as { value: string } | undefined;
    try {
      const value: unknown = row ? JSON.parse(row.value) : null;
      return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  function removedStart(agent: AgentKind, fake: boolean): string | null {
    const at = removedStarts()[startsKey(agent, fake)];
    return typeof at === "string" ? at : null;
  }
  const jsonText = (value: object | null) => (value === null ? null : JSON.stringify(value));

  return {
    all(): SessionRecord[] {
      return (db.prepare("SELECT * FROM sessions").all() as Row[]).map(toRecord);
    },
    insert(s: SessionRecord): void {
      insert.run(s.id, s.name, s.agent, s.command, s.originalCommand, s.profileId, s.cwd, s.status, s.exitCode, s.signal, s.createdAt, s.exitedAt,
        s.lastOutputAt, s.lastLine, s.cols, s.rows, s.fake ? 1 : 0, s.socketPath, s.agentName, s.agentPath, s.project, jsonText(s.git), s.tmux?.name ?? null, s.tmux?.role ?? null, s.signalToken, s.named ? 1 : 0, s.madeName, s.number, s.title, s.folder, s.account,
        jsonText(s.conversation), jsonText(s.switching), jsonText(s.atLimit), s.place);
    },
    /** Gives these sessions, by id, another place in the order. */
    setPlaces(places: ReadonlyMap<string, number>): void {
      transaction(db, () => {
        for (const [id, place] of places) updatePlace.run(place, id);
      });
    },
    save(s: SessionRecord): void {
      update.run(s.name, s.profileId, s.status, s.exitCode, s.signal, s.exitedAt, s.lastOutputAt, s.lastLine, s.cols, s.rows, jsonText(s.git), s.tmux?.name ?? null, s.named ? 1 : 0, s.number, s.title, s.folder,
        s.command, s.account, jsonText(s.conversation), jsonText(s.switching), jsonText(s.atLimit), s.id);
    },
    remove(id: string): void {
      db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    },
    /** Removes a session that did run: that its agent was used stays known. */
    forget({ id, agent, fake, createdAt }: SessionRecord): void {
      transaction(db, () => {
        if ((removedStart(agent, fake) ?? "") < createdAt) writeRemoved.run(REMOVED_KEY, JSON.stringify({ ...removedStarts(), [startsKey(agent, fake)]: createdAt }));
        this.remove(id);
      });
    },
    /** When the last of the forgotten sessions with this agent was started; null when there was none. */
    removedStart,
  };
}
