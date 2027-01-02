// Schema history. Never edit a step that has shipped — add a new one at the end.
import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { AgentKind } from "../../../shared/api.ts";
import { cleanName } from "../names.ts";

type BuiltinProfile = { id: string; name: string; agent: AgentKind; command: string };

/** The profiles step 1 seeds. Their ids are fixed so a later step can refer to them. */
const FIRST_PROFILES: readonly BuiltinProfile[] = [
  { id: "claude", name: "claude", agent: "claude", command: "claude" },
  { id: "claude-continue", name: "claude · continue", agent: "claude", command: "claude -c" },
  { id: "claude-resume", name: "claude · resume", agent: "claude", command: "claude -r" },
  { id: "codex", name: "codex", agent: "codex", command: "codex" },
  { id: "codex-resume", name: "codex · resume", agent: "codex", command: "codex resume" },
  { id: "codex-last", name: "codex · last", agent: "codex", command: "codex resume --last" },
  { id: "opencode", name: "opencode", agent: "opencode", command: "opencode" },
  { id: "opencode-continue", name: "opencode · continue", agent: "opencode", command: "opencode -c" },
  { id: "shell", name: "shell", agent: "shell", command: "" },
];

/**
 * Added by step 6: the stock profile for an agent started "on a project" — the one whose command
 * says where the project is ({project} becomes the folder, see docs/launch-pipeline.md). "--add-dir"
 * is our best knowledge of how claude is given a second folder to work in; the person can edit it.
 */
const PROJECT_PROFILE: BuiltinProfile = { id: "claude-project", name: "claude · project", agent: "claude", command: "claude --add-dir {project}" };
const PROJECT_PROFILE_AFTER = "claude-resume";

/** The profiles TDZ ships with, in the order a new installation lists them. */
export const BUILTIN_PROFILES: readonly BuiltinProfile[] = FIRST_PROFILES.flatMap((profile) => (profile.id === PROJECT_PROFILE_AFTER ? [profile, PROJECT_PROFILE] : [profile]));

/** One step. `fresh`: the database is being made now; there is nothing of an older version in it. */
export type Migration = (db: DatabaseSync, fresh: boolean) => void;

export const MIGRATIONS: readonly Migration[] = [
  // 1 — phase 1: sessions, profiles, locations, settings.
  (db) => {
    db.exec(`
      CREATE TABLE profiles (
        id      TEXT PRIMARY KEY,
        name    TEXT NOT NULL,
        agent   TEXT NOT NULL,
        command TEXT NOT NULL,
        builtin INTEGER NOT NULL DEFAULT 0,
        sort    INTEGER NOT NULL
      );
      CREATE TABLE locations (
        id           TEXT PRIMARY KEY,
        path         TEXT NOT NULL UNIQUE,
        last_used_at TEXT NOT NULL
      );
      CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL  -- JSON
      );
      CREATE TABLE sessions (
        id               TEXT PRIMARY KEY,
        name             TEXT NOT NULL,
        agent            TEXT NOT NULL,
        command          TEXT NOT NULL,  -- as launched, after fake-agent substitution
        original_command TEXT NOT NULL,  -- as asked for; what a restart resolves again
        profile_id       TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        cwd              TEXT NOT NULL,
        status           TEXT NOT NULL,
        exit_code        INTEGER,
        signal           TEXT,
        created_at       TEXT NOT NULL,
        exited_at        TEXT,
        last_output_at   TEXT,
        last_line        TEXT NOT NULL DEFAULT '',
        cols             INTEGER NOT NULL,
        rows             INTEGER NOT NULL,
        fake             INTEGER NOT NULL DEFAULT 0,
        socket_path      TEXT NOT NULL   -- where its host listens; kept because the host may have had to shorten it
      );
    `);
    const insert = db.prepare("INSERT INTO profiles (id, name, agent, command, builtin, sort) VALUES (?, ?, ?, ?, 1, ?)");
    FIRST_PROFILES.forEach((p, index) => insert.run(p.id, p.name, p.agent, p.command, index));
  },
  // 2 — phase 3: which zone agent a session was started from.
  (db) => {
    db.exec("ALTER TABLE sessions ADD COLUMN agent_name TEXT");
  },
  // 3 — agents and knowledge bases found in place. TDZ stores only what it cannot read from the
  // person's folders: which folders are roots, and per agent folder how to launch it and how to show it.
  // agent_name (step 2) stays as the display name; agent_path is the folder a session was started from.
  (db) => {
    db.exec(`
      CREATE TABLE agent_roots (
        id       TEXT PRIMARY KEY,
        path     TEXT NOT NULL UNIQUE,  -- real absolute path at the time it was added
        label    TEXT,                  -- NULL: show the folder name
        added_at TEXT NOT NULL
      );
      CREATE TABLE agent_meta (
        path       TEXT PRIMARY KEY,    -- the agent folder, absolute
        profile_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        command    TEXT,
        note       TEXT NOT NULL DEFAULT '',
        color      TEXT,                -- NULL: the server picks one
        hidden     INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE kb_sources (
        id       TEXT PRIMARY KEY,
        path     TEXT NOT NULL UNIQUE,  -- a knowledge base registered on its own; real absolute path
        label    TEXT,
        added_at TEXT NOT NULL
      );
      ALTER TABLE sessions ADD COLUMN agent_path TEXT;
    `);
  },
  // 4 — worktrees, tmux and signals: what a session needs to be started again the same way, and the project an agent was last run on.
  (db) => {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN project TEXT;       -- the folder an agent session was told to work in (TDZ_PROJECT); a restart reuses it
      ALTER TABLE sessions ADD COLUMN git TEXT;           -- JSON, the last known { branch, dirty, worktree } of its folder; NULL: not in a repository
      ALTER TABLE sessions ADD COLUMN tmux_name TEXT;     -- the tmux session its terminal is a client of, if any
      ALTER TABLE sessions ADD COLUMN tmux_role TEXT;     -- "attach" | "launch"
      ALTER TABLE sessions ADD COLUMN signal_token TEXT NOT NULL DEFAULT '';  -- its secret for POST /api/signal; '' (older sessions) matches nothing
      ALTER TABLE agent_meta ADD COLUMN project TEXT;     -- the project folder last used with this agent
    `);
  },
  // 5 — push notifications: this server's identity towards the push services (one VAPID key pair, made on first
  // use; the private half never leaves this table) and the devices that asked to be notified.
  (db) => {
    db.exec(`
      CREATE TABLE push_keys (
        id          INTEGER PRIMARY KEY CHECK (id = 1),  -- there is exactly one pair
        public_key  TEXT NOT NULL,                       -- base64url, handed to browsers for PushManager.subscribe
        private_key TEXT NOT NULL,                       -- base64url
        created_at  TEXT NOT NULL
      );
      CREATE TABLE push_subscriptions (
        id         TEXT PRIMARY KEY,
        endpoint   TEXT NOT NULL UNIQUE,  -- the push service URL of one browser on one device
        p256dh     TEXT NOT NULL,         -- that browser's public key (messages are encrypted to it)
        auth       TEXT NOT NULL,         -- and its shared secret
        label      TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_ok_at TEXT,                  -- last time the push service accepted a message for it
        last_error TEXT                   -- why the last message was not accepted; NULL after a success
      );
    `);
  },
  // 6 — the builtin profile "claude · project", listed right after the other claude profiles (whatever was
  // listed after those moves down one place).
  (db) => {
    if (db.prepare("SELECT 1 FROM profiles WHERE id = ?").get(PROJECT_PROFILE.id)) return;
    const before = db.prepare("SELECT sort FROM profiles WHERE id = ?").get(PROJECT_PROFILE_AFTER) as { sort: number } | undefined;
    const last = db.prepare("SELECT COALESCE(MAX(sort), -1) AS sort FROM profiles").get() as { sort: number };
    const sort = before ? before.sort + 1 : last.sort + 1;
    db.prepare("UPDATE profiles SET sort = sort + 1 WHERE sort >= ?").run(sort);
    db.prepare("INSERT INTO profiles (id, name, agent, command, builtin, sort) VALUES (?, ?, ?, ?, 1, ?)").run(PROJECT_PROFILE.id, PROJECT_PROFILE.name, PROJECT_PROFILE.agent, PROJECT_PROFILE.command, sort);
  },
  // 7 — "the agent needs you" survives a server restart: what stands for a running session (Session.attention), so that
  // a script waiting for review or a finished turn is not forgotten and "since when" stays true. A row goes with its session.
  (db) => {
    db.exec(`
      CREATE TABLE session_attention (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        kind       TEXT NOT NULL,              -- "needs-input" | "turn-done"
        source     TEXT NOT NULL,              -- "hook" | "screen"
        at         TEXT NOT NULL,              -- when it began
        message    TEXT NOT NULL,
        seen       INTEGER NOT NULL DEFAULT 0  -- the question was also seen on the session's screen (then the screen ends it)
      );
    `);
  },
  // 8: names, titles and where a shell is. `name` stays what it was (the typed name, else the made-up one), and it is now known which of the two it is.
  // Nobody wrote that down for the sessions there are, so: a name equal to what TDZ would have made up for that session
  // is taken to be made up; any other was typed, and goes on being shown as before.
  (db) => {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN named INTEGER NOT NULL DEFAULT 0;   -- the person typed the name
      ALTER TABLE sessions ADD COLUMN made_name TEXT NOT NULL DEFAULT ''; -- what TDZ made up; shown when no name is typed
      ALTER TABLE sessions ADD COLUMN number INTEGER NOT NULL DEFAULT 1;  -- from 2: put behind made_name, for sessions alive at the same time with the same one
      ALTER TABLE sessions ADD COLUMN title TEXT;                         -- the last useful terminal title; NULL: none
      ALTER TABLE sessions ADD COLUMN folder TEXT;                        -- where its shell is now; NULL: in cwd, or not known
    `);
    type Old = { id: string; name: string; original_command: string; profile_id: string | null; cwd: string; status: string; last_line: string; tmux_name: string | null; tmux_role: string | null };
    const profiles = new Map((db.prepare("SELECT id, name FROM profiles").all() as { id: string; name: string }[]).map((p) => [p.id, p.name]));
    const store = db.prepare("UPDATE sessions SET named = ?, made_name = ?, number = ? WHERE id = ?");
    const alive = new Map<string, number>();
    for (const s of db.prepare("SELECT * FROM sessions ORDER BY created_at, id").all() as Old[]) {
      // The label a name begins with: the profile's name (today's, or the one it shipped with) or the command's first word.
      const word = /^[^\s'"\\$`;&|<>(){}*?!#~=]+(?=\s|$)/.exec(s.original_command)?.[0];
      const label = s.original_command === "" ? "shell" : word ? basename(word) : "custom";
      const labels = [profiles.get(s.profile_id ?? ""), BUILTIN_PROFILES.find((p) => p.id === s.profile_id)?.name, label].filter((text) => text !== undefined);
      const made = s.tmux_role === "attach" ? [`tmux · ${s.tmux_name}`] : labels.map((text) => `${text} · ${basename(s.cwd) || s.cwd}`);
      const possible = made.map((name) => cleanName(name).slice(0, 100));
      const typed = !possible.includes(s.name);
      const madeName = typed ? possible[0]! : s.name;
      // Two that run now and are called the same: the later one is number 2 from here on.
      const lives = s.status === "starting" || s.status === "running" || (s.tmux_role === "launch" && s.last_line.startsWith("detached — still running in tmux"));
      const number = lives && !typed ? (alive.get(madeName) ?? 0) + 1 : 1;
      if (lives && !typed) alive.set(madeName, number);
      store.run(typed ? 1 : 0, madeName, number, s.id);
    }
  },
  // 9: the last usage reading of each account ("Usage" in shared/api.ts), so that a restarted server has something to show.
  (db) => {
    db.exec(`
      CREATE TABLE usage_readings (
        account TEXT PRIMARY KEY,
        reading TEXT NOT NULL      -- a UsageReading as JSON: only what TDZ understood, never what the CLI printed
      );
    `);
  },
  // 10: accounts. The first one of each CLI has the id its usage readings already go by. Sessions from before ran in those.
  (db) => {
    db.exec(`
      CREATE TABLE accounts (
        id         TEXT PRIMARY KEY,
        cli        TEXT NOT NULL,
        name       TEXT NOT NULL,
        color      TEXT,                        -- NULL: the CLI's own
        sort       INTEGER NOT NULL,            -- within its CLI
        config_dir TEXT UNIQUE,                 -- the folder TDZ made for it; NULL: the CLI's first account, no variable is set
        shared     INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      ALTER TABLE sessions ADD COLUMN account TEXT;    -- stays when the account is removed: a restart must not quietly run in another one
      ALTER TABLE profiles ADD COLUMN account TEXT REFERENCES accounts(id) ON DELETE SET NULL;
      ALTER TABLE agent_meta ADD COLUMN account TEXT REFERENCES accounts(id) ON DELETE SET NULL;
      UPDATE sessions SET account = agent WHERE agent IN ('claude', 'codex');
    `);
    const insert = db.prepare("INSERT INTO accounts (id, cli, name, sort, created_at) VALUES (?, ?, ?, 0, ?)");
    insert.run("claude", "claude", "Claude", new Date().toISOString());
    insert.run("codex", "codex", "Codex", new Date().toISOString());
  },
  // 11: moving a running Claude session to another account ("Switching" in shared/api.ts). Both are JSON and NULL when there is
  // nothing to say; what runs now has its conversation filled in when its hooks next speak.
  (db) => {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN conversation TEXT;  -- Claude's own id of the conversation it is in: { id, said, file }
      ALTER TABLE sessions ADD COLUMN switching TEXT;     -- a switch that waits, is under way or was not put away yet; survives a restart in the middle
    `);
  },
  // 12: the order of the sessions is the person's ("place" in shared/api.ts). It begins as the one they were listed in: the last started on top.
  (db) => {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN place INTEGER NOT NULL DEFAULT 0;  -- the higher, the nearer the top
      UPDATE sessions SET place = (
        SELECT COUNT(*) FROM sessions AS other
        WHERE other.created_at < sessions.created_at OR (other.created_at = sessions.created_at AND other.id >= sessions.id)
      );
    `);
  },
  // 13: themes. An installation from before there were any keeps the look it has until another is chosen; a new one starts with DEFAULT_THEME.
  (db, fresh) => {
    if (!fresh) db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('theme', ?)").run(JSON.stringify("original"));
  },
  // 14: messages that go to a session later, and which reset they are about ("The clock" in shared/api.ts).
  (db) => {
    db.exec(`
      CREATE TABLE session_clocks (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        kept TEXT NOT NULL         -- Kept in clock/store.ts, as JSON
      );
    `);
  },
  // 15: what a session does at a usage limit, where that was chosen for it alone. NULL: what the settings say.
  (db) => db.exec("ALTER TABLE sessions ADD COLUMN at_limit TEXT;"),
];
