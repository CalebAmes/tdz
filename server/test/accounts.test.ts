// Accounts: their folders, what makes a command run in one, and the way from "add" to a session.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Account, Session } from "../../shared/api.ts";
import { accountCliOf } from "../../shared/command.ts";
import { createAccounts, isSignIn } from "../src/accounts/index.ts";
import { freeFolder, linkMissing, makeFolder, slugOf } from "../src/accounts/folder.ts";
import { setupLines } from "../src/accounts/variables.ts";
import { createAccountStore } from "../src/db/accounts.ts";
import { MIGRATIONS } from "../src/db/migrations.ts";
import { migrate, openDatabase } from "../src/db/database.ts";
import { createProfileStore } from "../src/db/profiles.ts";
import { createSessionStore } from "../src/db/sessions.ts";
import { ApiFailure } from "../src/errors.ts";
import { plainHookLaunch, planLaunch } from "../src/sessions/pipeline.ts";
import { openEvents, openTerm, startTestServer, tempDir, testConfig, until } from "./helpers.ts";
import type { TestServer } from "./helpers.ts";

/** A home with a first account's folder as Claude Code leaves it, a login included. */
function homeWithClaude(): string {
  const home = tempDir();
  for (const dir of ["skills/review", "projects/-work-app", "file-history", "plugins", "todos"]) mkdirSync(join(home, ".claude", dir), { recursive: true });
  for (const file of ["settings.json", ".credentials.json", ".claude.json", "history.jsonl", "skills/review/SKILL.md"]) writeFileSync(join(home, ".claude", file), file);
  return home;
}
/** Every name, kind, size, time and content below a folder: equal before and after means nobody touched it. */
function fingerprint(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort().map((name) => {
    const found = lstatSync(join(dir, name));
    return [name, found.mode, found.size, found.mtimeMs, found.ino, found.isFile() ? readFileSync(join(dir, name), "utf8") : ""].join("|");
  });
}
const refused = (status: number, why: RegExp) => (err: unknown) => err instanceof ApiFailure && err.status === status && why.test(err.reason ?? "");

// ---- the folder ---------------------------------------------------------------------------------

test("a shared account's folder links what the first one has, never a login, and changes nothing there", () => {
  const home = homeWithClaude();
  const before = fingerprint(join(home, ".claude"));
  const dir = makeFolder(home, "Work", true);
  assert.deepEqual([dir, statSync(dir).mode & 0o777], [join(home, ".claude-work"), 0o700]);
  assert.deepEqual(readdirSync(dir).sort(), ["CLAUDE.md", "file-history", "projects", "settings.json", "skills"]);
  for (const name of ["file-history", "projects", "settings.json", "skills"]) assert.equal(readlinkSync(join(dir, name)), join(home, ".claude", name));
  assert.equal(readFileSync(join(dir, "CLAUDE.md"), "utf8"), "@~/.claude/CLAUDE.md\n");

  // what the first account gets later is linked later; what is under a name here already stays
  mkdirSync(join(home, ".claude", "commands"));
  writeFileSync(join(home, ".claude", "agents"), "not a folder");
  rmSync(join(dir, "settings.json"));
  writeFileSync(join(dir, "settings.json"), "its own by now");
  linkMissing(home, dir);
  assert.deepEqual(readdirSync(dir).sort(), ["CLAUDE.md", "commands", "file-history", "projects", "settings.json", "skills"]);
  assert.equal(readFileSync(join(dir, "settings.json"), "utf8"), "its own by now");
  rmSync(join(home, ".claude", "commands"), { recursive: true });
  rmSync(join(home, ".claude", "agents"));
  const clean = (lines: string[]) => lines.filter((line) => !line.startsWith("."));
  assert.deepEqual(clean(fingerprint(join(home, ".claude"))), clean(before));

  assert.deepEqual(readdirSync(makeFolder(home, "Employer", false)), [], "not shared: an empty folder");
  // a home where Claude Code was never used: nothing dangling
  assert.deepEqual(readdirSync(makeFolder(tempDir(), "Work", true)), ["CLAUDE.md"]);
});

test("a folder's name comes from the account's, stays in the home folder, and is never one that exists", () => {
  for (const [name, slug] of [["Work", "work"], ["../../etc", "etc"], ["Éva's $(id) `x`", "eva-s-id-x"], ["仕事", "account"], ["  ", "account"], ["a".repeat(80), "a".repeat(32)], ["-rf /", "rf"]]) assert.equal(slugOf(name!), slug);
  const home = tempDir();
  const elsewhere = tempDir();
  mkdirSync(join(home, ".claude-work"));
  writeFileSync(join(home, ".claude-work", "mine"), "x");
  writeFileSync(join(home, ".claude-work-2"), "a file");
  symlinkSync(elsewhere, join(home, ".claude-work-3"));
  symlinkSync(join(home, "nowhere"), join(home, ".claude-work-4"));
  assert.equal(freeFolder(home, "Work"), join(home, ".claude-work-5"));
  assert.equal(makeFolder(home, "Work", true), join(home, ".claude-work-5"));
  assert.deepEqual([readdirSync(join(home, ".claude-work")), readdirSync(elsewhere), existsSync(join(home, "nowhere"))], [["mine"], [], false]);
  for (let n = 6; n <= 50; n++) mkdirSync(join(home, `.claude-work-${n}`));
  assert.throws(() => makeFolder(home, "Work", true), refused(409, /exist already/));
});

// ---- the command --------------------------------------------------------------------------------

test("whose accounts a command can run in", () => {
  assert.deepEqual([accountCliOf("claude -r", "custom"), accountCliOf("/opt/bin/codex", "custom"), accountCliOf("cd x && claude", "claude"), accountCliOf("claude", "codex")], ["claude", "codex", "claude", "claude"]);
  for (const [command, kind] of [["", "claude"], ["cd x && claude", "custom"], ["opencode", "claude"], ["htop", "shell"]] as const) assert.equal(accountCliOf(command, kind), null, command);
});

/** What a command sees of the account's variables when it is started the way the pipeline says, with `env` around it and `profile` as the shell's own file. */
function seen(home: string, setup: string, { tmux = false, env = {}, profile = "" }: { tmux?: boolean; env?: Record<string, string>; profile?: string } = {}): string {
  const sessionDir = tempDir();
  writeFileSync(join(home, ".profile"), profile);
  const base = { PATH: "/usr/bin:/bin", SHELL: "/bin/sh", HOME: home };
  const launch = planLaunch(
    { id: "abcdefghij", sessionDir, token: "t", command: 'printf "%s|%s" "${CLAUDE_CONFIG_DIR-none}" "${CLAUDE_CODE_PLUGIN_CACHE_DIR-none}"', cwd: home, project: null, setup, tmux: tmux ? { client: { file: "/usr/bin/tmux", flags: [] }, name: "tdz-abcdefghij" } : null },
    { env: { ...base, ...env }, settings: { fakeAgents: false, hooks: { claude: true, codex: true, opencode: true } }, fakeAgentBin: "/x", hookLaunch: plainHookLaunch("/x"), serverUrl: "" },
  );
  if (!tmux) return execFileSync(launch.file, launch.args, { env: launch.env, cwd: launch.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (!env.CLAUDE_CONFIG_DIR) assert.ok(!/CLAUDE|\.claude/.test(JSON.stringify([launch.args, launch.env])), "tmux itself, and so its other sessions, are told nothing");
  return execFileSync("/bin/sh", [join(sessionDir, "tmux-run.sh")], { env: { ...base, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

test("the command gets its account's variables after the shell's own files, in tmux too; the first account gets none", () => {
  const home = tempDir();
  const odd = join(home, "it's $(touch PWNED) a;b");
  const plugins = join(home, ".claude", "plugins");
  const added = [odd, join(home, ".claude-work")];
  const first = setupLines({ cli: "claude", configDir: null, shared: false }, added, home, "/bin/sh");
  const shared = setupLines({ cli: "claude", configDir: odd, shared: true }, added, home, "/bin/sh");
  const apart = setupLines({ cli: "claude", configDir: added[1]!, shared: false }, added, home, "/bin/sh");
  assert.equal(setupLines({ cli: "claude", configDir: null, shared: false }, [], home, "/bin/sh"), "", "without added accounts nothing is different");
  assert.equal(setupLines({ cli: "codex", configDir: null, shared: false }, [], home, "/bin/zsh"), "");
  for (const tmux of [false, true]) {
    assert.equal(seen(home, shared, { tmux, profile: "export CLAUDE_CONFIG_DIR=/theirs\n" }), `${odd}|${plugins}`);
    assert.equal(seen(home, apart, { tmux }), `${added[1]}|none`);
    assert.equal(seen(home, first, { tmux }), "none|none");
    // left over from a session of an added account that started this tmux, or this TDZ
    const inherited = { CLAUDE_CONFIG_DIR: odd, CLAUDE_CODE_PLUGIN_CACHE_DIR: plugins };
    assert.equal(seen(home, first, { tmux, env: inherited }), "none|none");
    assert.equal(seen(home, apart, { tmux, env: inherited }), `${added[1]}|none`);
    // a folder the person chose is theirs
    assert.equal(seen(home, first, { tmux, env: { CLAUDE_CONFIG_DIR: "/theirs" } }), "/theirs|none");
    assert.equal(seen(home, first, { tmux, profile: "set -u\n" }), "none|none");
  }
  assert.ok(!existsSync(join(home, "PWNED")));
  // a shell that does not read "case … esac" gets the variable only
  assert.equal(setupLines({ cli: "claude", configDir: "/h/.claude-work", shared: false }, ["/h/.claude-work"], "/h", "/usr/bin/fish"), "export CLAUDE_CONFIG_DIR=/h/.claude-work\n");
});

// ---- the list -----------------------------------------------------------------------------------

test("names are cleaned and unique; the first account can be renamed but not removed", () => {
  const db = openDatabase(":memory:");
  const home = homeWithClaude();
  const accounts = createAccounts({ store: createAccountStore(db), home, env: { SHELL: "/bin/sh" }, log: () => {} });
  assert.deepEqual(accounts.list().map(({ id, folder, color }) => [id, folder, color]), [["claude", null, null], ["codex", null, null]]);
  const add = (name: unknown, share: unknown = true, cli: unknown = "claude") => accounts.add({ cli, name, share });
  for (const [input, why] of [[["", true], /name/], [["\u200b ", true], /name/], [[7, true], /name/], [["x".repeat(41), true], /longer/], [["claude", true], /already/], [["W", "yes"], /share/], [["W", true, "codex"], /only Claude/]] as const) {
    assert.throws(() => add(...(input as [unknown, unknown, unknown])), refused(400, why));
  }
  assert.deepEqual(readdirSync(home), [".claude"], "nothing was made for those");
  assert.deepEqual(accounts.plan("Work"), { display: "~/.claude-work", shares: ["settings.json", "skills", "projects", "file-history", "plugins"] });
  const work = add(" Work ");
  assert.deepEqual([work.name, work.display, work.shared], ["Work", "~/.claude-work", true]);
  assert.equal(new Set([work, add("B"), add("C"), add("D"), add("E")].map((a) => a.color)).size, 5);
  accounts.rename("claude", { name: "Private" });
  assert.throws(() => accounts.rename(work.id, { name: "private" }), refused(400, /already/));
  assert.equal(accounts.rename(work.id, { name: "WORK" }).display, "~/.claude-work", "its folder keeps its name");

  const profiles = createProfileStore(db);
  const kept = profiles.update("claude-resume", { account: work.id });
  assert.throws(() => profiles.update("claude", { account: "nobody" }), refused(400, /unknown account/));
  const store = createSessionStore(db);
  assert.equal(accounts.choose("claude", undefined, [null, kept.account]), work.id);
  assert.equal(accounts.choose("codex", undefined, [kept.account]), "codex", "a kept account of another CLI does not count");
  assert.equal(accounts.choose(null, undefined, [kept.account]), null);
  assert.throws(() => accounts.choose("codex", work.id, []), refused(400, /not one for this command/));
  assert.throws(() => accounts.choose(null, work.id, []), refused(400, /not one for this command/));

  assert.throws(() => accounts.remove("claude", 0), refused(409, /cannot be removed/));
  assert.throws(() => accounts.remove(work.id, 2), refused(409, /2 sessions run/));
  accounts.remove(work.id, 0);
  assert.deepEqual([existsSync(work.folder!), profiles.find("claude-resume")?.account], [true, null], "its folder stays; who kept it keeps none");
  assert.throws(() => accounts.setup(work.id), refused(409, /was removed/));
  // a folder that is gone, or is a link by now
  const other = accounts.list().find((a) => a.name === "B")!;
  rmSync(other.folder!, { recursive: true });
  assert.throws(() => accounts.setup(other.id), refused(409, /is gone: ~\/\.claude-b/));
  symlinkSync(join(home, ".claude"), other.folder!);
  assert.throws(() => accounts.setup(other.id), refused(409, /is gone/));
  assert.deepEqual(store.all(), []);
  db.close();
});

test("sessions from before accounts ran in the first one of their CLI", () => {
  const scratch = openDatabase(":memory:");
  const db = new (scratch.constructor as new (path: string) => typeof scratch)(":memory:");
  scratch.close();
  migrate(db, MIGRATIONS.slice(0, 9));
  const insert = db.prepare(`INSERT INTO sessions (id, name, agent, command, original_command, cwd, status, created_at, cols, rows, socket_path)
    VALUES (?, 'x', ?, ?, ?, '/tmp', 'exited', '2026-12-01T00:00:00.000Z', 80, 24, '/tmp/s')`);
  for (const kind of ["claude", "codex", "shell"]) insert.run(kind, kind, kind, kind);
  migrate(db);
  assert.deepEqual(createSessionStore(db).all().map((s) => [s.id, s.account]), [["claude", "claude"], ["codex", "codex"], ["shell", null]]);
  db.close();
});

// ---- from "add" to a session, with the stand-in claude ------------------------------------------

let server: TestServer;
before(async () => {
  const home = homeWithClaude();
  const env = { PATH: process.env.PATH, HOME: home, SHELL: "/bin/sh", FAKE_AGENT_SPEED: "0", FAKE_AGENT_HOME: join(home, "fake-agent") };
  server = await startTestServer({ home, env, usage: {} }); // (the stand-ins are asked, as they really are)
});
after(async () => {
  await server.destroy();
  rmSync(server.home, { recursive: true, force: true });
});
const ok = async <T>(method: string, path: string, body?: unknown, status = 200): Promise<T> => {
  const res = await server.api(method, path, body);
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body as T;
};
const ended = (id: string) => until(async () => {
  const session = await ok<Session>("GET", `/sessions/${id}`);
  return session.status === "exited" ? session : null;
}, "the session to end");

test("add an account, leave the sign-in, sign in, and run sessions in it", async () => {
  const events = await openEvents(server);
  const usageOf = (id: string) => events.usage.at(-1)?.accounts.find((a) => a.id === id);
  const work = await ok<Account>("POST", "/accounts", { cli: "claude", name: "Work", share: true }, 201);
  await until(() => events.accounts.at(-1)?.length === 3, "the page to be told");

  // the sign-in: a plain session with no hooks, in no list of folders; asked for twice, it is the same one
  const first = await ok<Session>("POST", `/accounts/${work.id}/sign-in`, {}, 201);
  assert.deepEqual([first.signIn, first.account, first.name, first.cwd, first.tmux], [true, work.id, "Sign in · Work", server.home, null]);
  assert.equal((await ok<Session>("POST", `/accounts/${work.id}/sign-in`, {}, 201)).id, first.id);
  assert.deepEqual([await ok("GET", "/locations"), isSignIn("claude auth login"), isSignIn("claude")], [[], true, false]);
  const meta = readFileSync(join(server.dataDir, "sessions", first.id, "meta.json"), "utf8");
  assert.ok(!meta.includes("--settings"));
  await ok("POST", `/sessions/${first.id}/kill`);
  await ended(first.id);
  await until(() => usageOf(work.id)?.problem?.kind === "signed-out", "the account to read as not signed in", 15_000);

  const second = await ok<Session>("POST", `/accounts/${work.id}/sign-in`, {}, 201);
  assert.notEqual(second.id, first.id);
  const term = await openTerm(server, second.id);
  await term.waitForOutput("Paste code");
  term.type("\r");
  assert.equal((await ended(second.id)).exitCode, 0);
  await term.close();
  await until(() => usageOf(work.id)?.reading, "its limits to be read", 15_000);
  await until(() => usageOf("claude")?.reading, "and the first account's", 15_000);
  assert.notEqual(usageOf(work.id)!.reading!.limits[0]!.percent, usageOf("claude")!.reading!.limits[0]!.percent);

  // a session in it, and one without a word about accounts
  const session = await ok<Session>("POST", "/sessions", { profileId: "claude", cwd: server.home, account: work.id }, 201);
  const plain = await ok<Session>("POST", "/sessions", { profileId: "claude", cwd: server.home }, 201);
  assert.deepEqual([session.account, session.signIn, plain.account], [work.id, false, "claude"]);
  const scriptOf = (id: string) => (JSON.parse(readFileSync(join(server.dataDir, "sessions", id, "meta.json"), "utf8")) as { args: string[] }).args.at(-1)!;
  assert.ok(scriptOf(session.id).includes(`\nexport CLAUDE_CONFIG_DIR=${work.folder}\nexport CLAUDE_CODE_PLUGIN_CACHE_DIR=${join(server.home, ".claude", "plugins")}\n`), scriptOf(session.id));
  assert.ok(!scriptOf(plain.id).includes("export CLAUDE"));
  assert.equal((await server.api("DELETE", `/accounts/${work.id}`)).status, 409, "a session runs in it");

  // started again, it is in the same account; so is one the profile or agent keeps it for
  await ok("POST", `/sessions/${session.id}/kill`);
  await ended(session.id);
  const again = await ok<Session>("POST", `/sessions/${session.id}/restart`, undefined, 201);
  assert.equal(again.account, work.id);
  await ok("PATCH", "/profiles/claude", { account: work.id });
  const kept = await ok<Session>("POST", "/sessions", { profileId: "claude", cwd: server.home }, 201);
  assert.equal(kept.account, work.id);
  assert.equal((await ok<Session>("POST", "/sessions", { command: "true", cwd: server.home }, 201)).account, null);
  assert.equal((await server.api("POST", "/sessions", { command: "true", cwd: server.home, account: work.id })).status, 400);
  assert.equal((await server.api("POST", "/accounts/codex/sign-in", {})).status, 409);

  for (const { id } of [again, kept, plain]) await ok("POST", `/sessions/${id}/kill`);
  for (const { id } of [again, kept, plain]) await ended(id);
  await ok("DELETE", `/accounts/${work.id}`, undefined, 204);
  assert.ok(existsSync(join(work.folder!, "fake-login")));
  const refusal = await server.api("POST", `/sessions/${again.id}/restart`);
  assert.deepEqual([refusal.status, /was removed/.test(refusal.body.reason)], [409, true]);
  await events.close();
});

test("an agent keeps the account it was last started in by hand", async () => {
  const root = join(server.home, "agents");
  mkdirSync(join(root, "neon"), { recursive: true });
  for (const dir of [root, join(root, "neon")]) writeFileSync(join(dir, "CLAUDE.md"), "x");
  await ok("POST", "/agent-roots", { path: root }, 201);
  const path = join(root, "neon");
  const two = await ok<Account>("POST", "/accounts", { cli: "claude", name: "Two", share: false }, 201);
  const byHand = await ok<Session>("POST", "/agents/sessions", { path, profileId: "claude", account: two.id }, 201);
  const next = await ok<Session>("POST", "/agents/sessions", { path }, 201);
  assert.deepEqual([byHand.account, next.account], [two.id, two.id]);
  assert.equal((await ok<{ account: string | null }>("PATCH", "/agents/meta", { path, account: null })).account, null);
  assert.equal((await server.api("PATCH", "/agents/meta", { path, account: "nobody" })).status, 400);
  const plain = await ok<Session>("POST", "/agents/sessions", { path }, 201);
  assert.equal(plain.account, "claude");
  for (const { id } of [byHand, next, plain]) await ok("POST", `/sessions/${id}/kill`);
});
