// The session manager's launch pipeline, restart, tmux endings, signals and git facts — with an
// in-memory host and stand-ins for git and tmux, so every turn of events can be produced at will.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Attention, Session, Worktree } from "../../shared/api.ts";
import { createAccounts } from "../src/accounts/index.ts";
import { createAccountStore } from "../src/db/accounts.ts";
import { openDatabase } from "../src/db/database.ts";
import { createLocationStore } from "../src/db/locations.ts";
import { createProfileStore } from "../src/db/profiles.ts";
import { createSessionStore } from "../src/db/sessions.ts";
import { createSettingsStore, defaultSettings } from "../src/db/settings.ts";
import { ApiFailure, wrongState } from "../src/errors.ts";
import { createSessionManager } from "../src/sessions/manager.ts";
import type { EndReason, SessionManagerDeps } from "../src/sessions/manager.ts";
import { rememberedTmux } from "../src/tmux/launch.ts";
import type { KnownTmux } from "../src/tmux/launch.ts";
import { createFakeHosts, tempDir, until } from "./helpers.ts";

type World = ReturnType<typeof world>;

/** A manager with everything around it faked, in a temp folder with a few real directories to start sessions in. */
function world(over: Partial<SessionManagerDeps> = {}) {
  const base = tempDir();
  const dirs = { agent: join(base, "agents", "neon"), repo: join(base, "app"), sub: join(base, "app", "packages", "web"), worktrees: join(base, "app.worktrees") };
  for (const dir of [dirs.agent, dirs.sub]) mkdirSync(dir, { recursive: true });
  const db = openDatabase(":memory:");
  const hosts = createFakeHosts();
  const settings = createSettingsStore(db, { ...defaultSettings(false), tmux: false });
  const logs: string[] = [];
  const accounts = createAccounts({ store: createAccountStore(db), home: base, env: { SHELL: "/bin/sh" }, log: (line) => logs.push(line) });
  const git = {
    made: [] as { dir: string; branch: string; base: string | null }[],
    failWith: null as Error | null,
    slowMs: 0,
    factsOf: new Map<string, Session["git"] | Error>(),
    port: {
      async facts(dir: string): Promise<Session["git"]> {
        if (git.slowMs > 0) await delay(git.slowMs);
        const facts = git.factsOf.get(dir) ?? null;
        if (facts instanceof Error) throw facts;
        return facts;
      },
      rootOf: async () => dirs.repo,
      async create(dir: string, branch: string, baseRef: string | null): Promise<Worktree> {
        if (git.failWith) throw git.failWith;
        git.made.push({ dir, branch, base: baseRef });
        const path = join(dirs.worktrees, branch.replaceAll("/", "-"));
        mkdirSync(join(path, "packages", "web"), { recursive: true }); // what is tracked in the repository
        return { path, display: path, branch, head: "12345678", dirty: false, main: false, locked: false, liveSessions: 0 };
      },
    },
  };
  const tmux = {
    path: "/opt/bin/tmux" as string | null,
    /** The tmux sessions that exist, by name, with tmux's id for each. */
    alive: new Map<string, string>(),
    /** tmux does not answer (it times out). */
    silent: false,
    /** A process id tmux reports for every session's pane. */
    panePid: 424242,
    chrome: { top: 0, bottom: 1 },
    /** What the clients' panes show, by the client's process. */
    shown: new Map<number, { command: string; folder: string; title: string }>(),
    shownAsked: 0,
    calls: [] as string[],
    /** A tmux session comes to exist (a client made it, or somebody did by hand). */
    add(name: string) {
      if (!tmux.alive.has(name)) tmux.alive.set(name, `$${tmux.alive.size + 7}`);
    },
    port: {
      client: async () => (tmux.path === null ? null : { file: tmux.path, flags: ["-u"] }),
      // (switching accounts is tested with a real one: switching.test.ts)
      holdPane: async () => null,
      paneNow: async () => null,
      paneRef: async () => null,
      respawnPane: async () => {},
      letPaneGo: async () => {},
      // (like the real one: a noted id counts only while one of the noted processes is still in that session)
      async find(name: string, known?: KnownTmux | null) {
        if (tmux.silent) throw new Error("tmux timed out after 2 s");
        return (known && known.panes.includes(tmux.panePid) && [...tmux.alive.values()].includes(known.id) ? known.id : tmux.alive.get(name)) ?? null;
      },
      has: async (name: string, known?: KnownTmux | null) => (tmux.silent ? null : (await tmux.port.find(name, known)) !== null),
      identify: async (name: string) => (tmux.silent || !tmux.alive.has(name) ? null : { id: tmux.alive.get(name)!, panes: [tmux.panePid] }),
      chrome: async () => tmux.chrome,
      async panesShown() {
        tmux.shownAsked++;
        if (tmux.silent) throw new Error("tmux timed out after 2 s");
        return new Map(tmux.shown);
      },
      async end(name: string, known: KnownTmux | null, mode: "polite" | "now", screenDir: string) {
        tmux.calls.push(`end ${name} ${known?.id ?? "-"} ${mode} ${screenDir}`);
        if (!tmux.silent) tmux.alive.delete(name);
      },
    },
  };
  const sessionsDir = join(base, "data", "sessions");
  const make = () => createSessionManager({
    store: createSessionStore(db),
    profiles: createProfileStore(db),
    locations: createLocationStore(db),
    settings,
    accounts,
    host: hosts.api,
    sessionsDir,
    fakeAgentBin: "/opt/tdz/fake-agent/bin",
    maxSessions: 20,
    env: { SHELL: "/bin/sh", PATH: "/usr/bin:/bin", HOME: base },
    agents: { launch: (path) => ({ path: String(path), name: "neon", cwd: String(path), profileId: null, command: "claude --add-dir {project}", account: null }) },
    serverUrl: () => "http://127.0.0.1:4321",
    git: git.port,
    tmux: tmux.port,
    stopConfirmMs: 300,
    log: (line) => logs.push(line),
    ...over,
  });
  const fakeOf = (id: string) => hosts.sessions.get(join(sessionsDir, id))!;
  const it = {
    base, dirs, db, hosts, settings, accounts, logs, git, tmux, manager: make(), sessionsDir, fakeOf,
    /** Waits until the session is no longer live and returns it. */
    ended: (id: string) => until(() => (it.manager.get(id).status === "running" || it.manager.get(id).status === "starting" ? null : it.manager.get(id)), `session ${id} to end`),
    /** Starts a session inside tmux (the setting on for that moment), the way the tmux client would make its tmux session. */
    async inTmux(input: object) {
      settings.update({ tmux: true });
      const session = await it.manager.create(input);
      settings.update({ tmux: false });
      tmux.add(session.tmux!.name);
      await until(() => rememberedTmux(join(sessionsDir, session.id)), "tmux's id for it to be noted");
      return session;
    },
    /** The server stops and starts again: a new manager on the same database, hosts and tmux. */
    async again() {
      it.manager.close();
      it.manager = make();
      await it.manager.reconcile();
    },
    destroy() {
      it.manager.close();
      db.close();
      rmSync(base, { recursive: true, force: true });
    },
  };
  return it;
}

async function refusal(work: Promise<unknown>): Promise<[number, string]> {
  try {
    await work;
  } catch (err) {
    if (err instanceof ApiFailure) return [err.status, err.reason ?? ""];
    throw err;
  }
  throw new Error("expected a refusal");
}

/** Every tmux client of the session ends as soon as it is there, until TDZ stops attaching new ones: the "detached" fallback. */
async function giveUp(w: World, id: string) {
  for (let round = 0; round < 12 && w.manager.get(id).status === "running"; round++) {
    const client = w.fakeOf(id);
    client.exit(1);
    await until(() => w.fakeOf(id) !== client || w.manager.get(id).status !== "running", "the next client, or the verdict");
  }
  assert.equal(w.manager.get(id).status, "exited");
}

async function withWorld(run: (w: World) => Promise<void>, over: Partial<SessionManagerDeps> = {}) {
  const w = world(over);
  try {
    await run(w);
  } finally {
    w.destroy();
  }
}

test("an agent session with a project and a worktree: the folder stays the agent's, the command and TDZ_PROJECT point into the worktree", () =>
  withWorld(async (w) => {
    const worktree = join(w.dirs.worktrees, "agent-night");
    w.git.factsOf.set(worktree, { branch: "agent/night", dirty: false, worktree: true });
    const session = await w.manager.create({ agentPath: w.dirs.agent, project: w.dirs.repo, worktree: { branch: "agent/night", base: "main" } });
    assert.deepEqual(w.git.made, [{ dir: w.dirs.repo, branch: "agent/night", base: "main" }]);
    // the command names the project through its variable — the folder's own name is never part of what a shell reads
    assert.deepEqual([session.cwd, session.agentPath, session.command, session.project], [w.dirs.agent, w.dirs.agent, 'claude --add-dir "$TDZ_PROJECT"', worktree]);
    // the card shows the git facts of where it works, not of the agents' own repository
    assert.deepEqual(session.git, { branch: "agent/night", dirty: false, worktree: true });
    const { meta } = w.fakeOf(session.id);
    assert.deepEqual([meta.cwd, meta.env.TDZ_PROJECT, meta.env.TDZ_SESSION_ID, meta.env.TDZ_URL, meta.chrome], [w.dirs.agent, worktree, session.id, "http://127.0.0.1:4321", undefined]);
    assert.match(meta.args[3]!, /exec "\$_tdz" --add-dir "\$TDZ_PROJECT"\n/);
    assert.deepEqual(w.manager.liveFolders(), [[w.dirs.agent, worktree]]);
    assert.ok(!("signalToken" in session) && !JSON.stringify(session).includes(meta.env.TDZ_SIGNAL_TOKEN!), "the secret stays on the server");

    // RESTART: the pipeline runs again from what was asked — with today's settings — and the worktree is reused, not made again
    w.fakeOf(session.id).exit(0);
    await w.ended(session.id);
    w.settings.update({ fakeAgents: true });
    const again = await w.manager.restart(session.id);
    assert.equal(w.git.made.length, 1);
    assert.deepEqual([again.created, again.session.cwd, again.session.command, again.session.fake, again.session.name, again.session.project], [true, w.dirs.agent, '/opt/tdz/fake-agent/bin/claude --add-dir "$TDZ_PROJECT"', true, session.name, worktree]);
    const second = w.fakeOf(again.session.id).meta;
    assert.equal(second.env.TDZ_PROJECT, worktree);
    assert.notEqual(second.env.TDZ_SIGNAL_TOKEN, meta.env.TDZ_SIGNAL_TOKEN, "a new session, a new secret");
    // the project folder is gone: a restart says so instead of starting somewhere else
    w.fakeOf(again.session.id).exit(0);
    await w.ended(again.session.id);
    rmSync(worktree, { recursive: true });
    assert.deepEqual(await refusal(w.manager.restart(again.session.id)), [409, `its project folder no longer exists: ${worktree}`]);
  }));

test("a project inside a repository keeps its place inside the new worktree; without a worktree the project is used as it is", () =>
  withWorld(async (w) => {
    const inside = await w.manager.create({ agentPath: w.dirs.agent, project: w.dirs.sub, worktree: { branch: "deep" } });
    assert.deepEqual([w.fakeOf(inside.id).meta.env.TDZ_PROJECT, inside.project], [join(w.dirs.worktrees, "deep", "packages", "web"), join(w.dirs.worktrees, "deep", "packages", "web")]);
    const plain = await w.manager.create({ agentPath: w.dirs.agent, project: w.dirs.repo, command: "codex" });
    assert.deepEqual([w.fakeOf(plain.id).meta.env.TDZ_PROJECT, plain.command, plain.project, w.git.made.length], [w.dirs.repo, "codex", w.dirs.repo, 1]);
  }));

test("a plain session in a new worktree starts in the same sub-folder there — as far down as the checkout has it", () =>
  withWorld(async (w) => {
    const session = await w.manager.create({ command: "htop", cwd: w.dirs.sub, worktree: { branch: "fix/login" } });
    assert.deepEqual(w.git.made, [{ dir: w.dirs.sub, branch: "fix/login", base: null }]);
    assert.deepEqual([session.cwd, session.name, session.project], [join(w.dirs.worktrees, "fix-login", "packages", "web"), "htop · web", null]);
    assert.equal(w.fakeOf(session.id).meta.cwd, session.cwd);
    assert.equal(w.fakeOf(session.id).meta.env.TDZ_PROJECT, undefined);
    // a folder the repository does not track is not in a fresh checkout: the nearest one that is
    mkdirSync(join(w.dirs.sub, "node_modules", ".cache"), { recursive: true });
    const deep = await w.manager.create({ command: "htop", cwd: join(w.dirs.sub, "node_modules", ".cache"), worktree: { branch: "other" } });
    assert.equal(deep.cwd, join(w.dirs.worktrees, "other", "packages", "web"));
    // RESTART is simply a session in that folder again
    w.fakeOf(session.id).exit(0);
    await w.ended(session.id);
    assert.equal((await w.manager.restart(session.id)).session.cwd, session.cwd);
    assert.equal(w.git.made.length, 2);
  }));

test("when the worktree cannot be made nothing is started; when something fails after it was made, the answer says where the worktree is", () =>
  withWorld(async (w) => {
    w.git.failWith = wrongState("the branch main already exists");
    assert.deepEqual(await refusal(w.manager.create({ command: "claude", cwd: w.dirs.repo, worktree: { branch: "main" } })), [409, "the branch main already exists"]);
    assert.deepEqual(await refusal(w.manager.create({ agentPath: w.dirs.agent, project: w.dirs.repo, worktree: { branch: "main" } })), [409, "the branch main already exists"]);
    assert.deepEqual([w.manager.list().length, w.hosts.sessions.size, existsSync(w.sessionsDir)], [0, 0, false]);

    w.git.failWith = null;
    w.hosts.launchError = new Error("the session host was not ready within 10000 ms");
    const [status, reason] = await refusal(w.manager.create({ command: "claude", cwd: w.dirs.repo, worktree: { branch: "left/behind" } }));
    assert.equal(status, 500);
    assert.equal(reason, `the session host was not ready within 10000 ms — the worktree ${join(w.dirs.worktrees, "left-behind")} was made and is still there`);
    assert.equal(w.manager.list().length, 0);
  }));

test("what cannot work is refused before anything is touched", () =>
  withWorld(async (w) => {
    const cases: [object, RegExp][] = [
      [{ command: "claude", cwd: w.dirs.repo, project: w.dirs.repo }, /project goes with agentPath/],
      [{ agentPath: w.dirs.agent, worktree: { branch: "x" } }, /needs the project it is made in/],
      [{ agentPath: w.dirs.agent }, /command of neon needs a project folder/],
      [{ command: "claude {project}", cwd: w.dirs.repo }, /contains \{project\}/],
      [{ agentPath: w.dirs.agent, project: join(w.base, "nope") }, /folder does not exist/],
      [{ agentPath: w.dirs.agent, project: w.dirs.repo, command: "claude --add-dir '{project}'", worktree: { branch: "x" } }, /outside single quotes/],
      [{ command: "claude", cwd: w.dirs.repo, worktree: "x" }, /worktree must be/],
      [{ command: "claude", cwd: w.dirs.repo, worktree: { base: "main" } }, /worktree\.branch is required/],
      [{ command: "claude", cwd: w.dirs.repo, worktree: { branch: "x", base: 5 } }, /worktree\.base/],
    ];
    for (const [input, reason] of cases) {
      const [status, text] = await refusal(w.manager.create(input));
      assert.equal(status, 400, JSON.stringify(input));
      assert.match(text, reason);
    }
    assert.deepEqual([w.git.made.length, w.manager.list().length], [0, 0]);
  }));

test("with the tmux setting on a session runs as a tmux client; sessions from before or after the switch are left as they were", () =>
  withWorld(async (w) => {
    const before = await w.manager.create({ command: "claude -r", cwd: w.dirs.repo });
    w.tmux.chrome = { top: 2, bottom: 0 };
    const inTmux = await w.inTmux({ command: "claude -r", cwd: w.dirs.repo });
    const after = await w.manager.create({ command: "claude -r", cwd: w.dirs.repo });
    assert.deepEqual([before.tmux, inTmux.tmux, after.tmux], [null, { name: `tdz-${inTmux.id}`, role: "launch" }, null]);
    assert.deepEqual([w.manager.get(before.id).tmux, w.fakeOf(before.id).meta.file, w.fakeOf(after.id).meta.file], [null, "/bin/sh", "/bin/sh"]);

    const { meta } = w.fakeOf(inTmux.id);
    const dir = join(w.sessionsDir, inTmux.id);
    // tmux gets fixed text, the made-up name and the run script's own path; the client starts in the session's folder
    // (where tmux will open its later windows), not in TDZ's directory for the session
    assert.deepEqual([meta.file, meta.args, meta.cwd], ["/opt/bin/tmux", ["-u", "new-session", "-A", "-s", `tdz-${inTmux.id}`, `exec /bin/sh ${dir}/tmux-run.sh`], w.dirs.repo]);
    assert.equal(inTmux.command, "claude -r");
    assert.deepEqual([meta.env.TDZ_SESSION_ID, meta.env.TDZ_SIGNAL_TOKEN, meta.env.TERM], [undefined, undefined, "xterm-256color"]);
    // the host is told which rows are tmux's status line (here: two at the top)
    assert.deepEqual(meta.chrome, { top: 2, bottom: 0 });
    const text = readFileSync(join(dir, "tmux-run.sh"), "utf8");
    assert.ok(text.includes(`export TDZ_SESSION_ID=${inTmux.id}\n`) && text.includes("export TDZ_URL=http://127.0.0.1:4321\n") && text.includes(`\nif cd -- ${w.dirs.repo}; then\n`) && /\n {2}\/bin\/sh -l -i -c '/.test(text), text);
    // what tmux calls the session, and what runs in it, is noted for later (renames, stops)
    assert.deepEqual(rememberedTmux(dir), { id: w.tmux.alive.get(inTmux.tmux!.name), panes: [424242] });
    assert.deepEqual([...w.manager.tmuxIds()], [[w.tmux.alive.get(inTmux.tmux!.name), inTmux.id]]);
  }));

test("the tmux setting is ignored, and said to be once, while there is no tmux", () =>
  withWorld(async (w) => {
    w.settings.update({ tmux: true });
    w.tmux.path = null;
    const first = await w.manager.create({ command: "claude", cwd: w.dirs.repo });
    const second = await w.manager.create({ command: "claude", cwd: w.dirs.repo });
    assert.deepEqual([first.tmux, second.tmux, w.fakeOf(first.id).meta.file], [null, null, "/bin/sh"]);
    assert.deepEqual(w.logs.filter((line) => /tmux/.test(line)), ["tmux is not available: sessions start without it"]);
  }));

test("a session TDZ started inside tmux IS its tmux session: when its client goes, it gets a new one — same id, still running, nothing forgotten", () =>
  withWorld(async (w) => {
    const session = await w.inTmux({ command: "claude", cwd: w.dirs.repo, name: "night shift" });
    const name = session.tmux!.name;
    const target = w.tmux.alive.get(name)!;
    const token = readFileSync(join(w.sessionsDir, session.id, "tmux-run.sh"), "utf8").match(/export TDZ_SIGNAL_TOKEN=(\S+)/)![1]!;
    const endings: [string, EndReason][] = [];
    const hosts: number[] = [];
    w.manager.onEnded((s, why) => endings.push([s.id, why]));
    w.manager.onHostState((_s, state) => hosts.includes(state.hostPid) || hosts.push(state.hostPid));
    const asking = { kind: "needs-input" as const, source: "hook" as const, at: "2026-12-02T10:00:00.000Z", message: "Claude needs your permission to use Bash" };
    w.manager.setAttention(session.id, asking);
    const firstHost = w.fakeOf(session.id);

    // prefix-d: the client goes (exit 0), the agent does not
    firstHost.print("[detached (from session x)]");
    firstHost.exit(0);
    await until(() => w.fakeOf(session.id) !== firstHost && hosts.length === 2, "a new client for it, and its first state heard");
    const now = w.manager.get(session.id);
    assert.deepEqual([now.status, now.id, now.name, now.tmux, now.attention, now.exitedAt], ["running", session.id, "night shift", { name, role: "launch" }, asking, null]);
    // the new client: the tmux program alone, aimed at tmux's id for the session, started in the folder the session works in
    const second = w.fakeOf(session.id);
    assert.deepEqual([second.meta.args, second.meta.cwd, second.meta.id, second.meta.socketPath, second.meta.chrome], [["-u", "attach-session", "-t", target], w.dirs.repo, session.id, firstHost.meta.socketPath, { top: 0, bottom: 1 }]);
    assert.equal(w.manager.signalSession(session.id, token)?.id, session.id, "what runs in there still speaks for the session");
    assert.deepEqual(endings, []);

    // the host dies without a word (TDZ's machine-side trouble), tmux carries on: again the same session, a third client
    second.vanish();
    await until(() => w.fakeOf(session.id) !== second, "a new client after the host vanished");
    assert.equal(w.manager.get(session.id).status, "running");
    // somebody renames the tmux session: it is still this session — known by tmux's id for it, not by its name
    w.tmux.alive.delete(name);
    w.tmux.alive.set("renamed-by-person", target);
    const third = w.fakeOf(session.id);
    third.exit(0);
    await until(() => w.fakeOf(session.id) !== third, "a new client after the rename");
    assert.deepEqual(w.fakeOf(session.id).meta.args, ["-u", "attach-session", "-t", target]);

    // the command inside ends with status 3: now the session is over, with that code and its pane's last screen
    writeFileSync(join(w.sessionsDir, session.id, "tmux-exit"), "3\n");
    writeFileSync(join(w.sessionsDir, session.id, "tmux-screen"), "all tests passed\n\x1b[1mbye\x1b[0m\n\n");
    w.tmux.alive.clear();
    const last = w.fakeOf(session.id);
    last.print("[exited]");
    last.exit(0);
    const over = await w.ended(session.id);
    assert.deepEqual([over.status, over.exitCode, over.signal, over.lastLine, over.attention], ["exited", 3, null, "bye", null]);
    assert.deepEqual(w.manager.finalSnapshot(session.id), { cols: over.cols, rows: over.rows, data: "all tests passed\r\n\x1b[1mbye\x1b[0m\r\n" });
    assert.deepEqual(endings, [[session.id, "ended"]]);
    assert.equal(w.manager.signalSession(session.id, token), null);
    // nothing to attach to any more: a restart starts over — a new session
    const fresh = await w.manager.restart(session.id);
    assert.deepEqual([fresh.created, fresh.session.id !== session.id, fresh.session.tmux, w.fakeOf(fresh.session.id).meta.file], [true, true, null, "/bin/sh"]);
  }));

test("a tmux client that cannot stay is not retried forever: the session reads 'detached' and says why, and is picked up again when asked", () =>
  withWorld(async (w) => {
    const session = await w.inTmux({ command: "claude", cwd: w.dirs.repo });
    const name = session.tmux!.name;
    const endings: EndReason[] = [];
    w.manager.onEnded((_s, why) => endings.push(why));
    // every client ends as soon as it is there
    for (let round = 0; round < 12 && w.manager.get(session.id).status === "running"; round++) {
      const client = w.fakeOf(session.id);
      client.exit(1);
      await until(() => w.fakeOf(session.id) !== client || w.manager.get(session.id).status !== "running", "the next client, or the verdict");
    }
    const given_up = w.manager.get(session.id);
    assert.deepEqual([given_up.status, given_up.exitCode, given_up.signal, given_up.lastLine], ["exited", null, null, `detached — still running in tmux as ${name} (its tmux client keeps ending)`]);
    assert.deepEqual(endings, ["detached"]);

    // tmux does not answer: rather no restart than a second copy of something that may still be running
    w.tmux.silent = true;
    assert.deepEqual(await refusal(w.manager.restart(session.id)), [409, `tmux did not say whether ${name} still exists; try again`]);
    w.tmux.silent = false;
    // RESTART: not a new session — this one again
    const back = await w.manager.restart(session.id);
    assert.deepEqual([back.created, back.session.id, back.session.status, back.session.exitedAt], [false, session.id, "running", null]);
    // …and so does opening its terminal, or attaching to it from the tmux list, should it be in that state again
    for (const pickUp of [() => w.manager.attach(session.id), () => w.manager.attachTmux(name, w.dirs.repo, {})]) {
      for (let round = 0; round < 12 && w.manager.get(session.id).status === "running"; round++) {
        const client = w.fakeOf(session.id);
        client.exit(1);
        await until(() => w.fakeOf(session.id) !== client || w.manager.get(session.id).status !== "running", "the next client, or the verdict");
      }
      assert.equal(w.manager.get(session.id).status, "exited");
      await delay(30);
      const got = await pickUp();
      assert.ok(got);
      assert.deepEqual([w.manager.get(session.id).status, w.manager.list().length], ["running", 1], "the same session, no twin");
      if ("close" in got) got.close();
      else assert.deepEqual([got.created, got.session.id], [false, session.id]);
    }
  }));

test("a session TDZ is only detached from keeps its agent's voice — what it said stands, it still signals — until tmux no longer has it: then it has ended", () =>
  withWorld(async (w) => {
    const session = await w.inTmux({ command: "claude", cwd: w.dirs.repo });
    const name = session.tmux!.name;
    const target = w.tmux.alive.get(name)!;
    const dir = join(w.sessionsDir, session.id);
    const token = readFileSync(join(dir, "tmux-run.sh"), "utf8").match(/export TDZ_SIGNAL_TOKEN=(\S+)/)![1]!;
    const endings: [EndReason, Attention | null][] = [];
    w.manager.onEnded((s, why) => endings.push([why, s.attention]));
    const turn: Attention = { kind: "turn-done", source: "hook", at: "2026-12-02T10:00:00.000Z", message: "done with the tests" };
    w.manager.setAttention(session.id, turn);

    await giveUp(w, session.id);
    const detached = w.manager.get(session.id);
    assert.deepEqual([detached.status, detached.lastLine, detached.attention], ["exited", `detached — still running in tmux as ${name} (its tmux client keeps ending)`, turn], "YOUR TURN is not dropped");
    assert.deepEqual(endings, [["detached", turn]]);
    // what runs in there still speaks for the session, and its next word is taken
    assert.equal(w.manager.signalSession(session.id, token)?.id, session.id);
    assert.equal(w.manager.signalSession(session.id, "not-the-token"), null);
    const asking: Attention = { kind: "needs-input", source: "hook", at: "2026-12-02T10:05:00.000Z", message: "Claude needs your permission to use Bash" };
    w.manager.setAttention(session.id, asking);
    assert.deepEqual([w.manager.get(session.id).attention, w.manager.list()[0]!.attention], [asking, asking]);

    // tmux still lists it — also while it does not answer questions about it: nothing changes
    await w.manager.noteTmuxList([{ id: target, name }]);
    w.tmux.silent = true;
    await w.manager.noteTmuxList([]);
    w.tmux.silent = false;
    // …and a terminal that was open when it was given up on is told so; it does not start the attaching over
    const clientsBefore = w.hosts.sessions.get(dir);
    assert.equal(await w.manager.attach(session.id, true), null);
    assert.deepEqual([w.manager.get(session.id).status, w.manager.get(session.id).attention, w.hosts.sessions.get(dir) === clientsBefore], ["exited", asking, true]);
    assert.deepEqual(endings, [["detached", turn]]);

    // tmux no longer has it (the agent finished, or the tmux server is gone): the card must not go on saying "still running in tmux"
    w.tmux.alive.delete(name);
    await w.manager.noteTmuxList([]);
    const over = w.manager.get(session.id);
    assert.deepEqual([over.status, over.exitCode, over.signal, over.lastLine, over.attention], ["exited", null, null, "its tmux session is gone — it ended while TDZ was not attached to it", null]);
    assert.deepEqual(endings.slice(1), [["ended", null]]);
    assert.equal(w.manager.signalSession(session.id, token), null);
    w.manager.setAttention(session.id, asking);
    assert.equal(w.manager.get(session.id).attention, null);
    // looked at again — by the list, by someone opening it — it is simply over: no second ending
    await w.manager.noteTmuxList([]);
    assert.equal(await w.manager.attach(session.id), null);
    assert.equal(endings.length, 2);
    assert.equal(createSessionStore(w.db).all().find((s) => s.id === session.id)!.lastLine, over.lastLine);
  }));

test("a detached session that ended in tmux meanwhile is settled with what its run script left — when it is opened, restarted, or the server starts again", () =>
  withWorld(async (w) => {
    const left = (id: string, code: string, screen: string) => {
      writeFileSync(join(w.sessionsDir, id, "tmux-exit"), code);
      writeFileSync(join(w.sessionsDir, id, "tmux-screen"), screen);
    };
    // opened: its real end is there to see
    const opened = await w.inTmux({ command: "claude", cwd: w.dirs.repo });
    await giveUp(w, opened.id);
    w.tmux.alive.delete(opened.tmux!.name);
    left(opened.id, "0\n", "42 tests passed\n\n");
    assert.equal(await w.manager.attach(opened.id), null);
    const seen = w.manager.get(opened.id);
    assert.deepEqual([seen.status, seen.exitCode, seen.lastLine], ["exited", 0, "42 tests passed"]);
    assert.equal(w.manager.finalSnapshot(opened.id)?.data, "42 tests passed\r\n");

    // RESTART: a new session — and the old card does not stay behind as "still running in tmux"
    const restarted = await w.inTmux({ command: "codex", cwd: w.dirs.repo });
    await giveUp(w, restarted.id);
    w.tmux.alive.delete(restarted.tmux!.name);
    const fresh = await w.manager.restart(restarted.id);
    assert.deepEqual([fresh.created, fresh.session.id !== restarted.id], [true, true]);
    assert.ok(!w.manager.get(restarted.id).lastLine.startsWith("detached"), w.manager.get(restarted.id).lastLine);

    // the server starts again after the tmux server went away
    const kept = await w.inTmux({ command: "opencode", cwd: w.dirs.repo });
    await giveUp(w, kept.id);
    w.tmux.alive.delete(kept.tmux!.name);
    left(kept.id, "3\n", "error: it broke\n");
    await w.again();
    const after = w.manager.get(kept.id);
    assert.deepEqual([after.status, after.exitCode, after.lastLine], ["exited", 3, "error: it broke"]);
  }));

test("somebody renames the tmux session of a TDZ session: attaching by its new name is this session — no twin — and the session's tmux name follows", () =>
  withWorld(async (w) => {
    const session = await w.inTmux({ command: "claude", cwd: w.dirs.repo });
    const name = session.tmux!.name;
    const target = w.tmux.alive.get(name)!;
    w.tmux.alive.delete(name);
    w.tmux.alive.set("renamed-by-person", target);

    // by tmux's id for it, which TDZ noted when it started it
    const byNewName = await w.manager.attachTmux("renamed-by-person", w.dirs.repo, {}, target);
    assert.deepEqual([byNewName.created, byNewName.session.id, w.manager.list().length], [false, session.id, 1]);

    await delay(10); // (what happened so far has been announced)
    let changes = 0;
    w.manager.onChange(() => changes++);
    await w.manager.noteTmuxList([{ id: target, name: "renamed-by-person" }]);
    assert.deepEqual(w.manager.get(session.id).tmux, { name: "renamed-by-person", role: "launch" });
    assert.deepEqual(createSessionStore(w.db).all().find((s) => s.id === session.id)!.tmux, { name: "renamed-by-person", role: "launch" });
    await until(() => changes === 1, "the new name to be announced");
    await w.manager.noteTmuxList([{ id: target, name: "renamed-by-person" }]);
    await delay(20);
    assert.equal(changes, 1, "the same list again is no news");
    // a session that merely has the id TDZ once noted (the tmux server started over; none of the noted processes is in it) is not it
    const other = await w.inTmux({ command: "codex", cwd: w.dirs.repo });
    const otherTarget = w.tmux.alive.get(other.tmux!.name)!;
    w.tmux.alive.delete(other.tmux!.name);
    w.tmux.alive.set("somebody-elses", otherTarget);
    w.tmux.panePid = 515151;
    await w.manager.noteTmuxList([{ id: target, name: "renamed-by-person" }, { id: otherTarget, name: "somebody-elses" }]);
    assert.deepEqual(w.manager.get(other.id).tmux, { name: other.tmux!.name, role: "launch" });
    w.tmux.panePid = 424242;

    // detached and renamed: what the card says names it as it is called now
    await giveUp(w, session.id);
    w.tmux.alive.delete("renamed-by-person");
    w.tmux.alive.set("renamed again", target);
    await w.manager.noteTmuxList([{ id: target, name: "renamed again" }]);
    const detached = w.manager.get(session.id);
    assert.deepEqual([detached.tmux?.name, detached.lastLine], ["renamed again", "detached — still running in tmux as renamed again (its tmux client keeps ending)"]);
    const back = await w.manager.attachTmux("renamed again", w.dirs.repo, {}, target);
    assert.deepEqual([back.created, back.session.id, back.session.status], [false, session.id, "running"]);
  }));

test("after a server restart: a tmux session whose client died meanwhile gets a new one, and one that had been given up on is tried again", () =>
  withWorld(async (w) => {
    const running = await w.inTmux({ command: "claude", cwd: w.dirs.repo });
    const detached = await w.inTmux({ command: "codex", cwd: w.dirs.repo });
    for (let round = 0; round < 12 && w.manager.get(detached.id).status === "running"; round++) {
      const client = w.fakeOf(detached.id);
      client.exit(1);
      await until(() => w.fakeOf(detached.id) !== client || w.manager.get(detached.id).status !== "running", "the next client, or the verdict");
    }
    assert.equal(w.manager.get(detached.id).status, "exited");
    const over = await w.inTmux({ command: "opencode", cwd: w.dirs.repo });
    w.tmux.alive.delete(over.tmux!.name);
    w.fakeOf(over.id).exit(0);
    await w.ended(over.id);

    // while the server is away the host of the running one dies
    const old = w.fakeOf(running.id);
    w.manager.close();
    old.vanish();
    await w.again();
    assert.deepEqual([running.id, detached.id, over.id].map((id) => w.manager.get(id).status), ["running", "running", "exited"]);
    assert.notEqual(w.fakeOf(running.id), old);
    assert.deepEqual(w.fakeOf(detached.id).meta.args, ["-u", "attach-session", "-t", w.tmux.alive.get(detached.tmux!.name)]);
  }));

test("STOP ends the tmux session of a session TDZ started there — before the client is told to go; it reads as stopped only when it is", () =>
  withWorld(async (w) => {
    for (const mode of ["polite", "now"] as const) {
      const session = await w.inTmux({ command: "claude", cwd: w.dirs.repo });
      const name = session.tmux!.name;
      const known = w.tmux.alive.get(name);
      const endings: EndReason[] = [];
      w.manager.onEnded((_s, why) => endings.push(why));
      await w.manager.stop(session.id, mode);
      // by tmux's id and the processes noted at the start; its screen of that moment goes into the session's folder
      assert.deepEqual(w.tmux.calls.splice(0), [`end ${name} ${known} ${mode} ${join(w.sessionsDir, session.id)}`]);
      const ended = await w.ended(session.id);
      assert.deepEqual([ended.status, ended.exitCode, ended.signal, endings.at(-1)], ["exited", null, mode === "now" ? "SIGKILL" : "SIGHUP", "stopped"]);
    }

    // tmux does not answer. The processes the session was started with are gone: stopped, whatever tmux says or does not.
    const quiet = await w.inTmux({ command: "claude", cwd: w.dirs.repo });
    w.tmux.silent = true;
    await w.manager.stop(quiet.id, "polite");
    assert.equal((await w.ended(quiet.id)).signal, "SIGHUP");
    // …but while one of them is still there, "stopped" is not claimed
    w.tmux.silent = false;
    const other = await w.manager.create({ command: "sleep 1000", cwd: w.dirs.repo });
    w.tmux.panePid = w.fakeOf(other.id).state.hostPid; // (a process the in-memory hosts count as alive)
    const stubborn = await w.inTmux({ command: "claude", cwd: w.dirs.repo });
    w.tmux.silent = true;
    await w.manager.stop(stubborn.id, "now");
    const unsure = await w.ended(stubborn.id);
    assert.deepEqual([unsure.exitCode, unsure.signal, unsure.lastLine], [null, null, `detached — still running in tmux as ${stubborn.tmux!.name} (could not confirm that it stopped: tmux did not answer)`]);
    // a plain session that was asked to stop says so too
    const endings: EndReason[] = [];
    w.manager.onEnded((_s, why) => endings.push(why));
    await w.manager.stop(other.id, "polite");
    await w.ended(other.id);
    assert.deepEqual(endings, ["stopped"]);
  }));

test("attaching to a tmux session: by tmux's id for the exact name, one TDZ session per tmux session, and gone from the list when let go", () =>
  withWorld(async (w) => {
    w.tmux.add("my work");
    w.tmux.add("$7"); // a session NAMED like tmux's id of the other one
    const endings: [string, string, EndReason][] = [];
    w.manager.onEnded((s, why) => endings.push([s.name, s.lastLine, why]));
    const { session, created } = await w.manager.attachTmux("my work", w.dirs.repo, { cols: 90, rows: 25 });
    assert.equal(created, true);
    assert.deepEqual(
      [session.name, session.agent, session.command, session.tmux, session.cwd, session.cols, session.profileId],
      ["tmux · my work", "custom", "tmux attach-session -t 'my work'", { name: "my work", role: "attach" }, w.dirs.repo, 90, null],
    );
    assert.deepEqual([w.fakeOf(session.id).meta.file, w.fakeOf(session.id).meta.args, w.fakeOf(session.id).meta.chrome], ["/opt/bin/tmux", ["-u", "attach-session", "-t", "$7"], { top: 0, bottom: 1 }]);
    assert.deepEqual(await w.manager.attachTmux("my work", w.dirs.repo, {}), { session: w.manager.get(session.id), created: false });
    // the one named "$7" is another session: its own id is what its client gets
    const odd = await w.manager.attachTmux("$7", w.dirs.repo, {});
    assert.deepEqual(w.fakeOf(odd.session.id).meta.args, ["-u", "attach-session", "-t", "$8"]);
    // the tmux setting does not wrap a client in another tmux
    w.settings.update({ tmux: true });
    w.tmux.add("other");
    assert.equal((await w.manager.attachTmux("other", w.dirs.repo, {})).session.tmux?.role, "attach");
    w.settings.update({ tmux: false });
    // two requests for one name at the same moment: one session
    w.tmux.add("twice");
    const [a, b] = await Promise.all([w.manager.attachTmux("twice", w.dirs.repo, {}), w.manager.attachTmux("twice", w.dirs.repo, {})]);
    assert.deepEqual([a.session.id === b.session.id, [a.created, b.created].sort(), w.manager.list().filter((s) => s.tmux?.name === "twice").length], [true, [false, true], 1]);
    // a name tmux does not have
    assert.equal((await refusal(w.manager.attachTmux("nothing", w.dirs.repo, {})))[0], 404);

    // STOP lets go of it: the tmux session is not TDZ's to end, and the TDZ session does not stay around as a stub
    await w.manager.stop(session.id, "polite");
    assert.deepEqual(w.tmux.calls, []);
    await until(() => w.manager.find(session.id) === null, "the session to leave the list");
    assert.deepEqual(endings, [["tmux · my work", "detached — still running in tmux as my work", "detached"]]);
    assert.ok(!existsSync(join(w.sessionsDir, session.id)) && w.tmux.alive.has("my work"));
    // the tmux session itself ends (its last program exits): that is an ending, and the window onto it goes too
    w.tmux.alive.delete("other");
    const otherId = w.manager.list().find((s) => s.tmux?.name === "other")!.id;
    w.fakeOf(otherId).exit(0);
    await until(() => w.manager.find(otherId) === null, "the other session to leave the list");
    assert.deepEqual(endings.at(-1)?.[2], "ended");
  }));

test("a window onto a tmux session left over from before is cleared away at the next start", () =>
  withWorld(async (w) => {
    w.tmux.add("my work");
    const { session } = await w.manager.attachTmux("my work", w.dirs.repo, {});
    const plain = await w.manager.create({ command: "claude", cwd: w.dirs.repo });
    // (as an earlier version left it: ended, but still listed)
    w.db.prepare("UPDATE sessions SET status = 'exited' WHERE id = ?").run(session.id);
    w.manager.close();
    w.manager = createSessionManager({
      store: createSessionStore(w.db), profiles: createProfileStore(w.db), locations: createLocationStore(w.db), settings: w.settings, accounts: w.accounts, host: w.hosts.api,
      sessionsDir: w.sessionsDir, fakeAgentBin: "/x", maxSessions: 20, tmux: w.tmux.port,
    });
    assert.deepEqual(w.manager.list().map((s) => s.id), [plain.id]);
  }));

test("signals: attention is set and cleared on a live session only, listeners hear every host state and each ending once", () =>
  withWorld(async (w) => {
    const session = await w.manager.create({ command: "claude", cwd: w.dirs.repo });
    const token = w.fakeOf(session.id).meta.env.TDZ_SIGNAL_TOKEN!;
    const states: [string, string, boolean | undefined][] = [];
    const endings: [Session, EndReason][] = [];
    let changes = 0;
    w.manager.onHostState((s, state) => states.push([s.id, state.lastLine, state.asking]));
    w.manager.onEnded((s, why) => endings.push([s, why]));
    w.manager.onChange(() => changes++);

    assert.equal(w.manager.signalSession(session.id, token)?.id, session.id);
    for (const [id, secret] of [[session.id, "wrong"], [session.id, ""], ["nosuchsess", token], [7, token], [session.id, null]] as const) assert.equal(w.manager.signalSession(id, secret), null);

    const asking: Attention = { kind: "needs-input", source: "hook", at: "2026-12-02T10:00:00.000Z", message: "Claude needs your permission to use Bash" };
    w.manager.setAttention(session.id, asking);
    assert.deepEqual(w.manager.get(session.id).attention, asking);
    await until(() => changes === 1, "the change to be announced");
    w.manager.setAttention(session.id, { ...asking }); // the same again is no news
    await delay(20);
    assert.equal(changes, 1);
    w.manager.setAttention(session.id, null);
    assert.equal(w.manager.get(session.id).attention, null);
    w.manager.setAttention("nosuchsess", asking); // harmless

    const fake = w.fakeOf(session.id);
    fake.state = { ...fake.state, asking: true };
    fake.print("Do you want to proceed?");
    assert.deepEqual(states.at(-1), [session.id, "Do you want to proceed?", true]);

    w.manager.setAttention(session.id, asking);
    fake.exit(0);
    const ended = await w.ended(session.id);
    assert.equal(ended.attention, null, "an ended session is not waiting for anyone");
    assert.deepEqual(endings.map(([s, why]) => [s.id, s.status, s.exitCode, s.attention, why]), [[session.id, "exited", 0, null, "ended"]]);
    w.manager.setAttention(session.id, asking);
    assert.equal(w.manager.get(session.id).attention, null);
    assert.equal(w.manager.signalSession(session.id, token), null, "an ended session has no say");
    assert.equal(w.manager.outlivesHost(session.id), false);
  }));

test("git facts: known when the session starts, looked at again in the background while it runs, kept when it ends or git cannot say", () =>
  withWorld(async (w) => {
    w.git.factsOf.set(w.dirs.repo, { branch: "main", dirty: false, worktree: false });
    const session = await w.manager.create({ command: "claude", cwd: w.dirs.repo });
    const elsewhere = await w.manager.create({ command: "claude", cwd: w.dirs.agent });
    assert.deepEqual([session.git, elsewhere.git], [{ branch: "main", dirty: false, worktree: false }, null]);
    await delay(10); // the sessions' own start has been announced
    let changes = 0;
    w.manager.onChange(() => changes++);
    await delay(60); // several rounds: nothing new, nothing announced
    assert.equal(changes, 0);
    w.git.factsOf.set(w.dirs.repo, { branch: "fix", dirty: true, worktree: false });
    await until(() => w.manager.get(session.id).git?.branch === "fix", "the new branch to show");
    assert.deepEqual(w.manager.get(session.id).git, { branch: "fix", dirty: true, worktree: false });
    await until(() => changes === 1, "the change to be announced");
    // git times out: what was known stays
    w.git.factsOf.set(w.dirs.repo, new Error("git timed out after 5 s"));
    await delay(60);
    assert.equal(w.manager.get(session.id).git?.branch, "fix");
    // a repository git is slow in does not hold up a session's start: the facts follow
    w.git.factsOf.set(w.dirs.sub, { branch: "slow", dirty: false, worktree: false });
    w.git.slowMs = 1500;
    const started = Date.now();
    const slow = await w.manager.create({ command: "claude", cwd: w.dirs.sub });
    assert.ok(Date.now() - started < 1200, `the session waited ${Date.now() - started} ms for git`);
    assert.equal(slow.git, null);
    w.git.slowMs = 0;
    await until(() => w.manager.get(slow.id).git?.branch === "slow", "the facts to follow");
    // ended: the last known facts stay with the record; it is not looked at any more
    w.fakeOf(session.id).exit(0);
    await w.ended(session.id);
    w.git.factsOf.set(w.dirs.repo, { branch: "later", dirty: false, worktree: false });
    await delay(60);
    assert.equal(w.manager.get(session.id).git?.branch, "fix");
    assert.deepEqual(createSessionStore(w.db).all().find((s) => s.id === session.id)!.git, { branch: "fix", dirty: true, worktree: false });
  }, { gitRefreshMs: 15 }));

// ---- names and titles ------------------------------------------------------------------------------

/** What a session is called and by whom. */
const called = ({ name, named, title }: Session) => [name, named, title];

test("two sessions of one kind in one folder get numbers that stay while they live; a free one is used again", () =>
  withWorld(async (w) => {
    const start = () => w.manager.create({ command: "claude", cwd: w.dirs.repo });
    const name = (id: string) => w.manager.get(id).name;
    const [one, two, three] = [await start(), await start(), await start()];
    assert.deepEqual([one, two, three].map((s) => s.name), ["claude · app", "claude · app 2", "claude · app 3"]);
    assert.equal((await w.manager.create({ command: "codex", cwd: w.dirs.repo })).name, "codex · app");
    w.fakeOf(one.id).exit(0);
    await w.ended(one.id);
    assert.deepEqual([name(one.id), name(two.id), name(three.id)], ["claude · app", "claude · app 2", "claude · app 3"], "nobody moves up");
    await w.again();
    assert.deepEqual([name(two.id), name(three.id)], ["claude · app 2", "claude · app 3"], "nor after a restart of the server");
    assert.equal((await start()).name, "claude · app", "the ended one does not count");
    // a typed name leaves its number to others; taking the name away gets a free one
    w.manager.rename(two.id, { name: "night shift" });
    assert.equal((await start()).name, "claude · app 2");
    assert.deepEqual(called(w.manager.rename(two.id, { name: "" })), ["claude · app 4", false, null]);
    // RESTART: made up again, among those that live now
    assert.deepEqual(called((await w.manager.restart(one.id)).session), ["claude · app 5", false, null]);
  }));

test("the agent's title: kept with the session, over a restart of the server and after its end; a typed name stands beside it; RESTART starts without one", () =>
  withWorld(async (w) => {
    const session = await w.manager.create({ command: "claude", cwd: w.dirs.repo });
    const fake = w.fakeOf(session.id);
    const now = () => w.manager.get(session.id);
    fake.title("✳ Claude Code");
    assert.equal(now().title, null);
    fake.title("✳ Fix the\u202e login");
    assert.deepEqual(called(now()), ["claude · app", false, "Fix the login"]);
    assert.deepEqual(called(w.manager.rename(session.id, { name: "mine" })), ["mine", true, "Fix the login"]);
    fake.title("✳ Write the tests");
    assert.deepEqual(called(now()), ["mine", true, "Write the tests"]);
    assert.deepEqual(called(w.manager.rename(session.id, { name: " " })), ["claude · app", false, "Write the tests"]);
    // a host of an older version says nothing about titles: what is known stands
    fake.state = { ...fake.state, title: undefined };
    await w.again();
    assert.equal(now().title, "Write the tests");
    // the agent takes its title away as it quits
    fake.title("");
    fake.exit(0);
    assert.equal((await w.ended(session.id)).title, "Write the tests");
    await w.again();
    assert.equal(now().title, "Write the tests");
    assert.deepEqual(called((await w.manager.restart(session.id)).session), ["claude · app", false, null]);
    // one set while the server was away is in the host's last word
    const other = await w.manager.create({ command: "claude", cwd: w.dirs.sub, name: "typed" });
    w.manager.close();
    w.fakeOf(other.id).title("✳ Last words");
    w.fakeOf(other.id).exit(0);
    await w.again();
    assert.deepEqual(called(await w.ended(other.id)), ["typed", true, "Last words"]);
    assert.deepEqual(called((await w.manager.restart(other.id)).session), ["typed", true, null]);
  }));

test("a title that keeps changing reaches subscribers at most once a second, and one that says nothing new not at all", () =>
  withWorld(async (w) => {
    const session = await w.manager.create({ command: "claude", cwd: w.dirs.repo });
    const fake = w.fakeOf(session.id);
    await delay(20);
    let told = 0;
    w.manager.onChange(() => told++);
    for (let i = 0; i < 60; i++) {
      fake.title(`✳ Step ${i}`);
      await delay(5);
    }
    assert.ok(told <= 2, `told ${told} times`);
    await until(() => told > 0 && w.manager.get(session.id).title === "Step 59", "the last title");
    await delay(1100);
    const before = told;
    fake.title("✳ Step 59");
    await delay(1100);
    assert.equal(told, before);
  }));

test("in tmux the title is the pane's, asked for when the session prints, not at every state; the client's own title does not count", () =>
  withWorld(async (w) => {
    const session = await w.inTmux({ command: "claude", cwd: w.dirs.repo });
    w.tmux.add("work");
    const { session: window } = await w.manager.attachTmux("work", w.dirs.repo, {});
    const show = (id: string, title: string, command = "claude") => w.tmux.shown.set(w.fakeOf(id).state.childPid!, { command, folder: w.dirs.sub, title });
    const title = (id: string) => w.manager.get(id).title;
    w.fakeOf(session.id).title('tdz-x:0:sh - "mac"'); // set-titles of the person's configuration
    show(session.id, "⠐ Fix the login");
    show(window.id, "✳ Write the tests");
    w.fakeOf(session.id).print("x\n");
    await until(() => title(session.id) === "Fix the login" && title(window.id) === "Write the tests", "both titles");
    // the agent in the tmux session TDZ only looks into ended, and the shell left its title standing; in the other one the agent took its title away
    show(window.id, "✳ Write the tests", "-zsh");
    show(session.id, "");
    const asked = w.tmux.shownAsked;
    for (let i = 0; i < 50; i++) w.fakeOf(session.id).print(`${i}\n`);
    await until(() => title(window.id) === null, "the window's title to go");
    assert.equal(title(session.id), "Fix the login");
    assert.ok(w.tmux.shownAsked - asked <= 2, `asked ${w.tmux.shownAsked - asked} times`);
    // tmux does not answer: what is known stands
    w.tmux.silent = true;
    w.fakeOf(session.id).print("y\n");
    await until(() => w.logs.some((line) => line.includes("panes show")), "the failure");
    assert.equal(title(session.id), "Fix the login");
    assert.equal(w.manager.get(session.id).folder, null, "an agent keeps the folder it was started in");
  }, { tmuxPanesMs: 50 }));

test("a shell in tmux is where its person took it: folder, name and branch go along, a restart begins where it was started", () =>
  withWorld(async (w) => {
    for (const dir of [w.dirs.repo, w.dirs.sub]) w.git.factsOf.set(dir, { branch: basename(dir), dirty: false, worktree: false });
    const shell = () => w.inTmux({ command: "", cwd: w.dirs.repo });
    const [one, two] = [await shell(), await shell()];
    w.tmux.add("work");
    const { session: window } = await w.manager.attachTmux("work", w.dirs.repo, {});
    const goTo = (id: string, folder: string, command = "zsh") => {
      w.tmux.shown.set(w.fakeOf(id).state.childPid!, { command, folder, title: "kai@mac: " + folder });
      w.fakeOf(id).print(`cd ${folder}\n`);
    };
    const now = (id: string) => {
      const { name, folder, cwd, git } = w.manager.get(id);
      assert.equal(cwd, w.dirs.repo);
      return [name, folder, git?.branch];
    };
    assert.deepEqual([now(one.id), now(two.id)], [["shell · app", null, "app"], ["shell · app 2", null, "app"]]);
    const seen: unknown[] = [];
    w.manager.onChange(() => seen.push(now(two.id)));
    goTo(two.id, w.dirs.sub);
    goTo(window.id, w.dirs.sub);
    const sub = basename(w.dirs.sub);
    await until(() => now(two.id)[1] !== null && now(window.id)[1] !== null, "both to follow");
    assert.deepEqual(now(two.id), [`shell · ${sub}`, w.dirs.sub, sub], "the first of its name there");
    assert.deepEqual(now(window.id), ["tmux · work", w.dirs.sub, sub]);
    assert.ok(seen.every((state) => ["app", sub].includes((state as string[])[2]!) && ((state as string[])[1] === null) === ((state as string[])[2] === "app")), "never the branch of another folder");
    // a program's own folder is not the shell's
    goTo(two.id, "/", "make");
    goTo(one.id, w.dirs.sub);
    await until(() => now(one.id)[1] !== null, "the other shell");
    assert.deepEqual([now(one.id)[0], now(two.id)[0]], [`shell · ${sub} 2`, `shell · ${sub}`], "who was there first keeps the name");
    // a typed name stays; without it, back home
    w.manager.rename(one.id, { name: "mine" });
    goTo(one.id, realpathSync(w.dirs.repo));
    await until(() => now(one.id)[1] === null, "the way back");
    assert.equal(now(one.id)[0], "mine");
    assert.equal(w.manager.rename(one.id, { name: "" }).name, "shell · app");
    await w.again();
    assert.deepEqual(now(two.id).slice(0, 2), [`shell · ${sub}`, w.dirs.sub], "remembered");
    w.tmux.alive.delete(w.manager.get(two.id).tmux!.name);
    w.fakeOf(two.id).exit(0);
    assert.equal((await w.ended(two.id)).folder, w.dirs.sub);
    const { session: again } = await w.manager.restart(two.id);
    assert.deepEqual([again.name, again.folder, again.cwd], ["shell · app 2", null, w.dirs.repo]);
  }, { tmuxPanesMs: 50 }));

test("an agent is in use while a session with it runs and as long as one was started lately, also a removed one; stand-ins count only when asked for", () =>
  withWorld(async (w) => {
    const day = 24 * 60 * 60_000;
    const inUse = (agent: "claude" | "codex") => w.manager.inUse(agent, Date.now() - 30 * day, false);
    /** Moves the start of a session back, as the next server finds it. */
    const age = async (id: string, days: number) => {
      w.db.prepare("UPDATE sessions SET created_at = ? WHERE id = ?").run(new Date(Date.now() - days * day).toISOString(), id);
      await w.again();
    };
    assert.deepEqual([inUse("claude"), inUse("codex")], [false, false]);
    const session = await w.manager.create({ profileId: "claude", cwd: w.dirs.repo });
    assert.deepEqual([inUse("claude"), inUse("codex")], [true, false]);
    await age(session.id, 40);
    assert.equal(inUse("claude"), true, "started long ago, and still running");
    w.fakeOf(session.id).exit(0);
    await w.ended(session.id);
    assert.equal(inUse("claude"), false);
    await age(session.id, 29);
    assert.equal(inUse("claude"), true);
    w.manager.remove(session.id);
    assert.equal(inUse("claude"), true, "clearing the list does not undo that it was used");
    await w.again();
    assert.equal(inUse("claude"), true);
    assert.equal(w.manager.inUse("claude", Date.now() - 28 * day, true), false, "the removed one counts from its start");

    // one TDZ is merely detached from still runs
    const detached = await w.inTmux({ profileId: "codex", cwd: w.dirs.repo });
    await giveUp(w, detached.id);
    assert.equal(w.manager.inUse("codex", Date.now() + day, false), true);

    w.settings.update({ fakeAgents: true });
    const fake = await w.manager.create({ command: "opencode", cwd: w.dirs.repo });
    assert.equal(fake.fake, true);
    const openCode = () => [false, true].map((fakes) => w.manager.inUse("opencode", Date.now() - day, fakes));
    assert.deepEqual(openCode(), [false, true]);
    w.fakeOf(fake.id).exit(0);
    await w.ended(fake.id);
    w.manager.remove(fake.id);
    assert.deepEqual(openCode(), [false, true]);

    // nothing ran: nothing was used
    w.settings.update({ fakeAgents: false });
    w.hosts.launchError = new Error("no");
    await assert.rejects(w.manager.create({ command: "opencode", cwd: w.dirs.repo }));
    assert.deepEqual(openCode(), [false, true]);
  }));
