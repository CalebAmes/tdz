import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_THEME, THEMES } from "../../shared/themes.ts";
import { migrate, openDatabase } from "../src/db/database.ts";
import { BUILTIN_PROFILES, MIGRATIONS } from "../src/db/migrations.ts";
import { NOTHING_KEPT, createClockStore } from "../src/clock/store.ts";
import { createLocationStore } from "../src/db/locations.ts";
import { createProfileStore } from "../src/db/profiles.ts";
import { createSessionStore } from "../src/db/sessions.ts";
import { createSettingsStore, defaultSettings } from "../src/db/settings.ts";
import { createAgentMetaStore } from "../src/db/agent-meta.ts";
import { createPlaces } from "../src/context/places.ts";
import { createContextSettingsStore } from "../src/context/settings.ts";
import { createKbIds } from "../src/kb/ids.ts";
import { DEFAULT_CONTEXT_SETTINGS } from "../../shared/api.ts";
import { ApiFailure } from "../src/errors.ts";
import { tempDir } from "./helpers.ts";

const status = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    if (err instanceof ApiFailure) return err.status;
    throw err;
  }
  return 0;
};

test("a new database gets the schema and the builtin profiles, in WAL mode", () => {
  const dir = tempDir();
  try {
    const db = openDatabase(join(dir, "nested", "tdz.db"));
    assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, MIGRATIONS.length);
    assert.equal((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
    const profiles = createProfileStore(db).list();
    assert.deepEqual(profiles.map((p) => [p.name, p.command]), [
      ["claude", "claude"], ["claude · continue", "claude -c"], ["claude · resume", "claude -r"], ["claude · project", "claude --add-dir {project}"],
      ["codex", "codex"], ["codex · resume", "codex resume"], ["codex · last", "codex resume --last"],
      ["opencode", "opencode"], ["opencode · continue", "opencode -c"], ["shell", ""],
    ]);
    assert.ok(profiles.every((p) => p.builtin));
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("opening again changes nothing: no second seed, edits to builtins are kept", () => {
  const dir = tempDir();
  try {
    const path = join(dir, "tdz.db");
    let db = openDatabase(path);
    createProfileStore(db).update("claude", { command: "claude --model opus" });
    db.close();
    db = openDatabase(path);
    migrate(db); // and once more on an open database
    const profiles = createProfileStore(db).list();
    assert.equal(profiles.length, BUILTIN_PROFILES.length);
    assert.equal(profiles.find((p) => p.id === "claude")?.command, "claude --model opus");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrations run in order, each once, and a failing step leaves no trace", () => {
  const db = openDatabase(":memory:");
  const base = MIGRATIONS.length;
  const ran: number[] = [];
  const steps = [
    ...MIGRATIONS,
    (d: typeof db) => { ran.push(1); d.exec("CREATE TABLE extra (x)"); },
    (d: typeof db) => { ran.push(2); d.exec("CREATE TABLE half (x)"); throw new Error("boom"); },
  ];
  assert.throws(() => migrate(db, steps), /boom/);
  const version = () => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  assert.equal(version(), base + 1);
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'half'").get(), undefined);
  assert.throws(() => migrate(db, steps), /boom/);
  assert.deepEqual(ran, [1, 2, 2]);
  // a database from a newer TDZ is refused rather than misread
  assert.throws(() => migrate(db, MIGRATIONS), /newer than this TDZ/);
  db.close();
});

/** A database as an earlier TDZ left it: only the first `version` migration steps applied. */
function databaseAt(version: number) {
  const scratch = openDatabase(":memory:");
  const db = new (scratch.constructor as new (path: string) => typeof scratch)(":memory:");
  scratch.close();
  migrate(db, MIGRATIONS.slice(0, version));
  return db;
}

test("a database from before agents-in-place gains the new tables; its sessions keep their agent name and have no agent folder", () => {
  const db = databaseAt(2);
  db.prepare(`INSERT INTO sessions (id, name, agent, command, original_command, profile_id, cwd, status, created_at, cols, rows, socket_path, agent_name)
    VALUES ('abcdefghij', 'neon', 'claude', 'claude', 'claude', 'claude', '/tmp', 'exited', '2026-12-01T00:00:00.000Z', 80, 24, '/tmp/s', 'neon')`).run();
  migrate(db);
  const [old] = createSessionStore(db).all();
  assert.deepEqual([old!.agentName, old!.agentPath, old!.profileId], ["neon", null, "claude"]);
  for (const table of ["agent_roots", "agent_meta", "kb_sources"]) assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = ?").get(table), table);
  db.close();
});

test("the profile for agents on a project joins an older database right after the claude profiles; the person's own profiles and edits stay", () => {
  const db = databaseAt(5);
  db.prepare("INSERT INTO profiles (id, name, agent, command, sort) VALUES ('own', 'mine', 'custom', 'htop', 9)").run();
  db.prepare("UPDATE profiles SET command = 'claude -r --verbose' WHERE id = 'claude-resume'").run();
  migrate(db);
  const profiles = createProfileStore(db);
  assert.deepEqual(profiles.list().map((p) => p.name), ["claude", "claude · continue", "claude · resume", "claude · project", "codex", "codex · resume", "codex · last", "opencode", "opencode · continue", "shell", "mine"]);
  assert.deepEqual(profiles.list().map((p) => p.sort), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const added = profiles.list().find((p) => p.id === "claude-project")!;
  assert.deepEqual([added.agent, added.command, added.builtin], ["claude", "claude --add-dir {project}", true]);
  assert.equal(profiles.find("claude-resume")?.command, "claude -r --verbose");
  assert.equal(profiles.find("own")?.command, "htop");
  migrate(db); // once
  assert.equal(profiles.list().length, 11);
  db.close();
});

test("a database from before worktrees and tmux: its sessions have no project, git facts or tmux, and a token nothing matches; agents have no project", () => {
  const db = databaseAt(3);
  db.prepare(`INSERT INTO sessions (id, name, agent, command, original_command, profile_id, cwd, status, created_at, cols, rows, socket_path, agent_name, agent_path)
    VALUES ('abcdefghij', 'neon', 'claude', 'claude', 'claude', 'claude', '/tmp', 'exited', '2026-12-01T00:00:00.000Z', 80, 24, '/tmp/s', 'neon', '/a/neon')`).run();
  db.prepare("INSERT INTO agent_meta (path, note) VALUES ('/a/neon', 'kept')").run();
  migrate(db);
  const store = createSessionStore(db);
  const [old] = store.all();
  assert.deepEqual([old!.project, old!.git, old!.tmux, old!.signalToken, old!.agentPath], [null, null, null, "", "/a/neon"]);
  assert.deepEqual(createAgentMetaStore(db).get("/a/neon"), { profileId: null, command: null, note: "kept", color: null, hidden: false, project: null, account: null });

  // what this version stores comes back as stored; git facts follow the session through its life
  const fresh = { ...old!, id: "bcdefghijk", project: "/p/app.worktrees/fix", git: { branch: "fix", dirty: false, worktree: true }, tmux: { name: "tdz-bcdefghijk", role: "launch" as const }, signalToken: "s3cret" };
  store.insert(fresh);
  store.save({ ...fresh, git: { branch: null, dirty: true, worktree: true } });
  assert.deepEqual(store.all().find((s) => s.id === fresh.id), { ...fresh, git: { branch: null, dirty: true, worktree: true } });
  db.prepare("UPDATE sessions SET git = 'not json', tmux_role = 'odd' WHERE id = ?").run(fresh.id);
  assert.deepEqual([store.all().find((s) => s.id === fresh.id)!.git, store.all().find((s) => s.id === fresh.id)!.tmux], [null, null]);
  db.close();
});

test("a database from before the order was the person's: it begins as the one the sessions were listed in, the last started on top", () => {
  const db = databaseAt(11);
  const insert = db.prepare("INSERT INTO sessions (id, name, agent, command, original_command, cwd, status, created_at, cols, rows, socket_path) VALUES (?, ?, 'shell', '', '', '/tmp', ?, ?, 80, 24, '/tmp/s')");
  const at = (second: number) => `2026-12-01T00:00:0${second}.000Z`;
  for (const [id, status, second] of [["bbbbbbbbbb", "running", 2], ["dddddddddd", "exited", 4], ["cccccccccc", "running", 1], ["aaaaaaaaaa", "running", 2], ["eeeeeeeeee", "running", 3]] as const) insert.run(id, id[0]!, status, at(second));
  migrate(db);
  const store = createSessionStore(db);
  const order = () => store.all().sort((a, b) => b.place - a.place).map((s) => s.name).join("");
  assert.equal(order(), "deabc", "(two of the same moment: by their id, as in the list)");
  assert.deepEqual(store.all().map((s) => s.place).sort(), [1, 2, 3, 4, 5]);
  store.setPlaces(new Map([["cccccccccc", 5], ["dddddddddd", 1]]));
  store.save(store.all().find((s) => s.name === "a")!);
  migrate(db); // once
  assert.equal(order(), "ceabd");
  db.close();
});

test("a database from before the clock: what it holds stays, and a session's clock goes with the session", () => {
  const db = databaseAt(13);
  db.exec("INSERT INTO sessions (id, name, agent, command, original_command, cwd, status, created_at, cols, rows, socket_path, place) VALUES ('aaaaaaaaaa', 'a', 'claude', '', '', '/tmp', 'running', '2026-12-01T00:00:00.000Z', 80, 24, '/tmp/s', 7)");
  migrate(db);
  const clocks = createClockStore(db);
  assert.deepEqual([createSessionStore(db).all().map(({ id, place }) => [id, place]), clocks.all()], [[["aaaaaaaaaa", 7]], []]);
  const kept = { ...NOTHING_KEPT, account: "claude", spent: "2026-12-01T03:00:00.000Z" };
  clocks.save("aaaaaaaaaa", kept);
  migrate(db); // once
  assert.deepEqual(clocks.all(), [["aaaaaaaaaa", kept]]);
  db.exec("DELETE FROM sessions");
  assert.deepEqual(clocks.all(), []);
  db.close();
});

test("agent metadata is kept per folder; a listing query takes exactly the folders at and below a root", () => {
  const db = openDatabase(":memory:");
  const meta = createAgentMetaStore(db);
  assert.deepEqual(meta.get("/a/root"), { profileId: null, command: null, note: "", color: null, hidden: false, project: null, account: null });
  const set = (path: string, note: string) => meta.set(path, { profileId: null, command: null, note, color: null, hidden: false, project: null, account: null });
  set("/a/root", "root");
  set("/a/root/neon", "neon");
  set("/a/root/team/sake", "sake");
  set("/a/rootbeer", "a sibling whose name starts the same");
  set("/a/100%_done", "wildcards in a name");
  set("/a/100%_done/x", "below it");
  set("/a/100XYdone/x", "what the wildcards would match");
  meta.set("/a/root/neon", { profileId: "claude", command: "claude -c", note: "changed", color: "#ff4a3d", hidden: true, project: "/p/app", account: "claude" });
  assert.deepEqual(meta.get("/a/root/neon"), { profileId: "claude", command: "claude -c", note: "changed", color: "#ff4a3d", hidden: true, project: "/p/app", account: "claude" });
  assert.deepEqual([...meta.below("/a/root").keys()].sort(), ["/a/root", "/a/root/neon", "/a/root/team/sake"]);
  assert.deepEqual([...meta.below("/a/100%_done").keys()].sort(), ["/a/100%_done", "/a/100%_done/x"]);
  // a deleted profile leaves the folder without one
  createProfileStore(db).update("claude", { name: "Claude" });
  db.prepare("DELETE FROM profiles WHERE id = 'claude'").run();
  assert.equal(meta.get("/a/root/neon").profileId, null);
  assert.deepEqual([...meta.below("/a/rootbeer").keys()], ["/a/rootbeer"]);
  db.close();
});

test("knowledge-base ids: the same folder has the same id for as long as the database lives, and no other installation's", () => {
  const dir = tempDir();
  try {
    const path = join(dir, "tdz.db");
    let db = openDatabase(path);
    const first = createKbIds(db)("/home/me/agents/kb");
    assert.match(first, /^[0-9a-f]{16}$/);
    assert.notEqual(createKbIds(db)("/home/me/agents/neon/kb"), first);
    db.close();
    db = openDatabase(path);
    assert.equal(createKbIds(db)("/home/me/agents/kb"), first);
    db.close();
    const other = openDatabase(":memory:");
    assert.notEqual(createKbIds(other)("/home/me/agents/kb"), first, "not guessable from the path");
    // the fake-agents switch is not disturbed by the other things kept in the settings table
    assert.equal(createSettingsStore(other, defaultSettings(true)).get().fakeAgents, true);
    other.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("context settings: the defaults until changed; a stored value that is no longer valid falls back to them", () => {
  const db = openDatabase(":memory:");
  const home = tempDir();
  try {
    const lines: string[] = [];
    const deps = { places: createPlaces({ home, tdzRoot: join(home, "tdz"), dataDir: join(home, "tdz", "data"), allowOutsideHome: false }), home, log: (line: string) => lines.push(line) };
    const store = createContextSettingsStore(db, deps);
    assert.deepEqual(store.get(), DEFAULT_CONTEXT_SETTINGS);
    const changed = store.set({ ...DEFAULT_CONTEXT_SETTINGS, scanDepth: 5 });
    assert.equal(createContextSettingsStore(db, deps).get().scanDepth, 5);
    assert.deepEqual(changed, { ...DEFAULT_CONTEXT_SETTINGS, scanDepth: 5 });
    // what an earlier, laxer version accepted is not trusted on reading it back
    db.prepare("UPDATE settings SET value = ? WHERE key = 'context'").run(JSON.stringify({ ...DEFAULT_CONTEXT_SETTINGS, kbDirs: ["kb", ".ssh"] }));
    assert.deepEqual(createContextSettingsStore(db, deps).get(), DEFAULT_CONTEXT_SETTINGS);
    assert.match(lines[0]!, /stored context settings are not usable \(kbDirs/);
  } finally {
    db.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("profiles: create, edit, delete; builtins cannot be deleted", () => {
  const db = openDatabase(":memory:");
  const profiles = createProfileStore(db);
  const made = profiles.create({ name: "  aider  ", agent: "custom", command: " aider --yes " });
  assert.deepEqual({ name: made.name, agent: made.agent, command: made.command, builtin: made.builtin }, { name: "aider", agent: "custom", command: "aider --yes", builtin: false });
  assert.equal(profiles.list().at(-1)?.id, made.id);
  assert.equal(profiles.update(made.id, { name: "aider!" }).command, "aider --yes");
  assert.equal(status(() => profiles.create({ name: "", agent: "custom", command: "x" })), 400);
  assert.equal(status(() => profiles.create({ name: "x", agent: "robot", command: "x" })), 400);
  assert.equal(status(() => profiles.create({ name: "x", agent: "custom", command: "a\nb" })), 400);
  assert.equal(status(() => profiles.update("nope", { name: "x" })), 404);
  assert.equal(status(() => profiles.remove("claude")), 409);
  assert.equal(status(() => profiles.remove(made.id)), 0);
  assert.equal(status(() => profiles.remove(made.id)), 404);
  db.close();
});

test("locations are remembered once, most recent first", () => {
  const dir = tempDir();
  try {
    const db = openDatabase(":memory:");
    const locations = createLocationStore(db);
    locations.touch(dir, new Date(1000));
    locations.touch("/no/such/folder", new Date(2000));
    locations.touch(dir, new Date(3000));
    const list = locations.list();
    assert.deepEqual(list.map((l) => [l.path, l.exists]), [[dir, true], ["/no/such/folder", false]]);
    locations.remove(list[1]!.id);
    assert.equal(locations.list().length, 1);
    assert.equal(status(() => locations.remove("nope")), 404);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new database begins with the default theme; one from before there were themes keeps the original look until another is chosen", () => {
  const fresh = openDatabase(":memory:");
  assert.equal(createSettingsStore(fresh, defaultSettings(false)).get().theme, DEFAULT_THEME);
  fresh.close();
  const db = databaseAt(12);
  migrate(db);
  const settings = createSettingsStore(db, defaultSettings(false));
  assert.equal(settings.get().theme, "original");
  for (const bad of ["neon", "", null, 1]) assert.equal(status(() => settings.update({ theme: bad })), 400, JSON.stringify(bad));
  for (const { id } of THEMES) assert.equal(settings.update({ theme: id }).theme, id);
  settings.update({ theme: "night-city" });
  migrate(db); // once
  assert.equal(settings.get().theme, "night-city");
  db.prepare("UPDATE settings SET value = ? WHERE key = 'theme'").run(JSON.stringify("from a later version"));
  assert.equal(settings.get().theme, DEFAULT_THEME);
  db.close();
});

test("settings follow the configured default until they are changed", () => {
  const db = openDatabase(":memory:");
  assert.equal(createSettingsStore(db, defaultSettings(true)).get().fakeAgents, true);
  const settings = createSettingsStore(db, defaultSettings(false));
  assert.deepEqual(settings.get(), { theme: "night-city", fakeAgents: false, tmux: true, hooks: { claude: true, codex: true, opencode: true }, notify: { needsInput: true, turnDone: false, exited: false }, usage: { claude: "auto", codex: "auto" }, autoContinue: false, autoSwitch: false });
  assert.equal(settings.update({ fakeAgents: true }).fakeAgents, true);
  assert.equal(createSettingsStore(db, defaultSettings(false)).get().fakeAgents, true);
  assert.equal(status(() => settings.update({ fakeAgents: "yes" })), 400);
  db.close();
});

test("grouped settings change one switch at a time; nothing is stored when any part of a change is refused", () => {
  const db = openDatabase(":memory:");
  const settings = createSettingsStore(db, defaultSettings(false));
  assert.deepEqual(settings.update({ hooks: { codex: false } }).hooks, { claude: true, codex: false, opencode: true });
  assert.deepEqual(settings.update({ notify: { exited: true }, hooks: {} }).notify, { needsInput: true, turnDone: false, exited: true });
  assert.deepEqual(settings.get().hooks, { claude: true, codex: false, opencode: true });
  for (const bad of [{ hooks: { gemini: true } }, { hooks: { claude: "yes" } }, { hooks: [true] }, { notify: null }, { notify: { needsInput: 1 } }, { tmux: "on" }]) {
    assert.equal(status(() => settings.update({ fakeAgents: true, ...bad })), 400, JSON.stringify(bad));
  }
  assert.equal(settings.get().fakeAgents, false, "the valid half of a refused change is not stored either");
  // a stored value of another shape (an older version, a hand edit) reads as the default, switch by switch
  db.prepare("UPDATE settings SET value = ? WHERE key = 'hooks'").run(JSON.stringify({ claude: false, codex: "x", extra: true }));
  db.prepare("UPDATE settings SET value = ? WHERE key = 'notify'").run("not json");
  assert.deepEqual([settings.get().hooks, settings.get().notify], [{ claude: false, codex: true, opencode: true }, { needsInput: true, turnDone: false, exited: false }]);
  db.close();
});

test("the usage switches of an older version read as choices: off as never, on as automatic", () => {
  const db = openDatabase(":memory:");
  const settings = createSettingsStore(db, defaultSettings(false));
  settings.update({ usage: {} });
  const stored = (value: unknown) => {
    db.prepare("UPDATE settings SET value = ? WHERE key = 'usage'").run(JSON.stringify(value));
    return settings.get().usage;
  };
  assert.deepEqual(stored({ claude: true, codex: false }), { claude: "auto", codex: "never" });
  assert.deepEqual(stored({ codex: true }), { claude: "auto", codex: "auto" });
  assert.deepEqual(stored({ claude: "always", codex: "sometimes" }), { claude: "always", codex: "auto" });
  // a change of one of them stores the other as it reads now
  stored({ claude: true, codex: false });
  assert.deepEqual(settings.update({ usage: { claude: "always" } }).usage, { claude: "always", codex: "never" });
  assert.deepEqual(settings.update({ usage: { codex: "auto" } }).usage, { claude: "always", codex: "auto" });
  for (const bad of [false, "on", null]) assert.equal(status(() => settings.update({ usage: { codex: bad } })), 400);
  db.close();
});

test("tmux is on until the person turns it off, and is only shown as on while tmux can be used", () => {
  const db = openDatabase(":memory:");
  let problem: string | null = null;
  const settings = () => createSettingsStore(db, defaultSettings(false), { tmuxProblem: () => problem });
  const reads = () => [settings().get().tmux, settings().shown().tmux];
  assert.deepEqual(reads(), [true, true], "never touched");
  settings().update({ notify: { exited: true } });
  assert.deepEqual(reads(), [true, true], "a change of something else says nothing about tmux");
  problem = "tmux was not found";
  assert.deepEqual(reads(), [true, false], "wanted, but not what happens");
  problem = null;
  settings().update({ tmux: false });
  assert.deepEqual(reads(), [false, false], "off by hand stays off");
  settings().update({ tmux: true });
  assert.deepEqual(reads(), [true, true]);
  db.close();
});

test("the tmux setting cannot be turned on while tmux is unavailable, and can always be turned off", () => {
  const db = openDatabase(":memory:");
  let problem: string | null = "tmux was not found";
  const settings = createSettingsStore(db, defaultSettings(false), { tmuxProblem: () => problem });
  assert.throws(() => settings.update({ tmux: true }), (err: unknown) => err instanceof ApiFailure && err.status === 400 && /tmux was not found/.test(err.reason ?? ""));
  assert.equal(settings.update({ tmux: false }).tmux, false);
  problem = null;
  assert.equal(settings.update({ tmux: true }).tmux, true);
  problem = "gone again";
  assert.equal(settings.get().tmux, true, "what is stored stays; launching ignores it while tmux is missing");
  assert.equal(settings.update({ tmux: false }).tmux, false);
  db.close();
});

test("a database from before titles: names TDZ made up are told from typed ones, nobody's name is lost, and twins that run get numbers", () => {
  const db = databaseAt(7);
  db.prepare("UPDATE profiles SET name = 'codex fast' WHERE id = 'codex'").run();
  db.prepare("INSERT INTO profiles (id, name, agent, command, builtin, sort) VALUES ('gone', 'my agent', 'claude', 'claude -v', 0, 20)").run();
  const insert = db.prepare(`INSERT INTO sessions (id, name, agent, command, original_command, profile_id, cwd, status, last_line, created_at, cols, rows, socket_path, tmux_name, tmux_role)
    VALUES (?, ?, 'claude', ?, ?, ?, ?, ?, ?, ?, 80, 24, '/tmp/s', ?, ?)`);
  type Old = { name: string; command?: string; profile?: string | null; cwd?: string; status?: string; line?: string; tmux?: [string, string] };
  const old: Record<string, Old> = {
    first: { name: "claude · app", status: "running" },
    second: { name: "claude · app", status: "running" },
    typedTwin: { name: "claude app", status: "running" },
    ended: { name: "claude · app" },
    detached: { name: "claude · app", line: "detached — still running in tmux as tdz-x", tmux: ["tdz-x", "launch"] },
    typed: { name: "night shift" },
    profileName: { name: "claude · resume · app", command: "claude -r", profile: "claude-resume" },
    renamedProfile: { name: "codex · app", command: "codex", profile: "codex" },
    renamedSince: { name: "codex fast · app", command: "codex", profile: "codex" },
    adHoc: { name: "htop · web", command: "/usr/bin/htop -d 5", profile: null, cwd: "/srv/web" },
    shell: { name: "shell · /", command: "", profile: null, cwd: "/" },
    odd: { name: "custom · app", command: "(cd x && y)", profile: null },
    invisible: { name: "claude · app", cwd: "/srv/a\u202epp" },
    otherFolder: { name: "claude · web" },
    window: { name: "tmux · work", command: "", profile: null, status: "running", tmux: ["work", "attach"] },
    lostProfile: { name: "his agent · app", command: "claude -v", profile: null },
  };
  Object.entries(old).forEach(([id, { name, command = "claude", profile = "claude", cwd = "/srv/app", status = "exited", line = "", tmux }], index) =>
    insert.run(id, name, command, command, profile, cwd, status, line, `2026-12-01T00:00:${String(index).padStart(2, "0")}.000Z`, tmux?.[0] ?? null, tmux?.[1] ?? null));
  migrate(db);
  const records = new Map(createSessionStore(db).all().map((s) => [s.id, s]));
  for (const [id, { name }] of Object.entries(old)) assert.equal(records.get(id)!.name, name, "every name is still there");
  const named = Object.keys(old).filter((id) => records.get(id)!.named);
  assert.deepEqual(named, ["typedTwin", "typed", "otherFolder", "lostProfile"], "in doubt it counts as typed, and is shown as before");
  assert.deepEqual(["first", "second", "ended", "detached"].map((id) => records.get(id)!.number), [1, 2, 1, 3]);
  assert.deepEqual(["typed", "adHoc", "lostProfile", "window"].map((id) => records.get(id)!.madeName), ["claude · app", "htop · web", "claude · app", "tmux · work"]);
  assert.ok([...records.values()].every((s) => s.title === null && s.folder === null));

  const store = createSessionStore(db);
  const fresh = { ...records.get("first")!, id: "fresh", name: "mine", named: true, number: 4, title: "Fix the login", folder: "/srv/web" };
  store.insert(fresh);
  assert.deepEqual(store.all().find((s) => s.id === "fresh"), fresh);
  store.save({ ...fresh, name: "claude · app", named: false, number: 5, title: null, folder: null });
  assert.deepEqual(store.all().find((s) => s.id === "fresh"), { ...fresh, name: "claude · app", named: false, number: 5, title: null, folder: null });
  db.close();
});
