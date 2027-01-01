// Moving a running Claude session to another account, end to end: real session hosts, a real tmux on a private socket (where
// there is one), the stand-in claude with its conversations saved per config folder, and the hooks that tell TDZ which one it is in.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Account, Session, SwitchCheck } from "../../shared/api.ts";
import { isAlive, readState } from "../../host/src/client.ts";
import { locateTmux } from "../src/tmux/locate.ts";
import { growTree, signalTree } from "../src/tmux/process-tree.ts";
import { openTerm, startTestServer, tempDir, until } from "./helpers.ts";
import type { TermClient, TestServer } from "./helpers.ts";

const found = await locateTmux({ configured: null, env: process.env });
const noTmux = found.path === null && "tmux is not installed";
const socketDir = tempDir();
const dataDir = tempDir();
const home = `${dataDir}-home`;
const env = (): Record<string, string | undefined> => {
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|TDZ_|TMUX)/.test(name)));
  // The stand-ins come first in PATH as well: whatever a test starts by mistake, it is not the person's own claude.
  return { ...own, PATH: `${join(import.meta.dirname, "../../fake-agent/bin")}:${process.env.PATH}`, HOME: home, TMUX_TMPDIR: socketDir, SHELL: "/bin/sh", FAKE_AGENT_SPEED: "4", FAKE_AGENT_PROJECTS: "1", FAKE_AGENT_HOME: join(dataDir, "fake-agent") };
};

let port = 0;
let server: TestServer;
let work: Account;
let apart: Account;
const start = () => startTestServer({ dataDir, home, config: { TDZ_PORT: String(port), ...(found.path ? { TDZ_TMUX: found.path } : {}) }, env: env(), tmuxStopStepMs: 250, closeStepMs: 1500 });

before(async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => probe.once("listening", resolve));
  port = (probe.address() as AddressInfo).port;
  await new Promise((resolve) => probe.close(resolve));
  for (const dir of [".claude/projects", ".claude/skills", "work"]) mkdirSync(join(home, dir), { recursive: true });
  for (const file of ["settings.json", ".credentials.json", ".claude.json"]) writeFileSync(join(home, ".claude", file), file);
  server = await start();
  await server.api("PATCH", "/settings", { tmux: false });
  work = (await server.api("POST", "/accounts", { cli: "claude", name: "Work", share: true })).body;
  apart = (await server.api("POST", "/accounts", { cli: "claude", name: "Apart", share: false })).body;
});
after(async () => {
  if (found.path) {
    const tmux = (...args: string[]) => spawnSync(found.path!, args, { env: env(), encoding: "utf8", timeout: 5000 }).stdout;
    const tree = await growTree(new Map(), tmux("list-panes", "-a", "-F", "#{pane_pid}").split("\n").filter(Boolean).map(Number), process.env);
    tmux("kill-server");
    if (tree) signalTree(tree, "SIGKILL");
  }
  await server.destroy();
  for (const dir of [home, socketDir]) rmSync(dir, { recursive: true, force: true });
});

type Seen = { id: string; term: TermClient; screen(): string };
const now = async (id: string): Promise<Session> => (await server.api("GET", `/sessions/${id}`)).body;
const check = async (id: string): Promise<SwitchCheck> => (await server.api("GET", `/sessions/${id}/switch`)).body;
const go = (id: string, account: string, when = "now") => server.api("POST", `/sessions/${id}/switch`, { account, when });
const phaseIs = (id: string, phase: string | null, ms = 20_000) => until(async (): Promise<Session | null> => (((await now(id)).switching?.phase ?? null) === phase ? now(id) : null), `the switch of ${id} to be ${phase}`, ms);
const shows = (seen: Seen, text: string, ms = 20_000) => until(() => seen.screen().includes(text), `"${text}" on the screen`, ms);

async function look(id: string): Promise<Seen> {
  const term = await openTerm(server, id);
  await term.waitFor("snapshot");
  return { id, term, screen: () => term.messages.map((message) => (message.t === "snapshot" ? message.data : "")).join("") + term.output() };
}
async function launch(command = "claude --dangerously-skip-permissions", more: object = {}): Promise<Seen> {
  const made = await server.api("POST", "/sessions", { command, cwd: join(home, "work"), cols: 100, rows: 30, ...more });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const seen = await look(made.body.id);
  await shows(seen, "for shortcuts");
  return seen;
}
async function inTmux<T>(work: () => Promise<T>): Promise<T> {
  await server.api("PATCH", "/settings", { tmux: true });
  return work().finally(() => server.api("PATCH", "/settings", { tmux: false }));
}
/** Says something and waits for the answer's end. */
async function say(seen: Seen, text: string) {
  seen.term.type(`${text}\r`);
  await until(async () => (await now(seen.id)).attention?.kind === "turn-done", `the answer to "${text}"`, 30_000);
}

/** The stand-in's process in a session, whether in tmux or not: it is the one node below the session's first process. */
function agentPid(id: string): number {
  const known = (() => {
    try {
      return (JSON.parse(readFileSync(join(dataDir, "sessions", id, "tmux-id"), "utf8")) as { panes: number[] }).panes[0]!;
    } catch {
      return readState(join(dataDir, "sessions", id))!.childPid!;
    }
  })();
  const all = execFileSync("ps", ["-A", "-o", "pid=,ppid=,args="], { encoding: "utf8" }).split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter((match) => match !== null);
  const below = (pid: number): string[][] => [...all.filter((match) => Number(match[1]) === pid), ...all.filter((match) => Number(match[2]) === pid).flatMap((match) => below(Number(match[1])))];
  return Number(below(known).find((match) => match[3]!.includes("--flavor claude"))?.[1] ?? 0);
}
/** The config folder a process was started with; null: no variable. */
const folderOf = (pid: number) => / CLAUDE_CONFIG_DIR=(\S+)/.exec(execFileSync("ps", ["eww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }))?.[1] ?? null;
const conversations = () => readdirSync(join(home, ".claude", "projects"), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".jsonl"));
/** All of a folder but its conversations. */
const besides = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => !name.startsWith("projects")).sort().map((name) => {
  const stat = lstatSync(join(dir, name));
  return [name, stat.mode, stat.size, stat.mtimeMs, stat.ino].join("|");
});

for (const tmux of [false, true]) {
  test(`one of three sessions moves${tmux ? ", inside tmux" : ""}: the others, the folders and the next session's account stay as they are`, { skip: tmux && noTmux }, async () => {
    const [remember, goOn] = tmux ? ["remember udon", "and carry on"] : ["remember ramen", "and go on"];
    const begin = (command?: string) => (tmux ? inTmux(() => launch(command)) : launch(command));
    const moving = await begin("claude --dangerously-skip-permissions --model fake-opus-4-1 'hello from the start'");
    const quiet = await launch();
    const busy = await launch();
    await until(async () => (await now(moving.id)).attention?.kind === "turn-done", "the first answer", 30_000);
    await say(moving, remember);
    await say(quiet, "stay here");
    busy.term.type("a long story\r");
    await until(async () => (await check(busy.id)).working, "the busy one to be working");

    const folders = [join(home, ".claude"), work.folder!];
    const before = { record: await now(moving.id), agents: [quiet, busy].map(({ id }) => agentPid(id)), quietScreen: quiet.screen(), folders: folders.map(besides), old: agentPid(moving.id) };
    assert.deepEqual(await check(moving.id), {
      problem: null, working: false, background: [], fresh: false,
      accounts: [{ id: work.id, problem: null }, { id: apart.id, problem: "Apart keeps its conversations to itself." }],
    });
    const [saved] = conversations().filter((name) => readFileSync(join(home, ".claude/projects", name), "utf8").includes(remember));
    const conversation = /([^/]+)\.jsonl$/.exec(saved!)![1]!;

    // a double click, and one on another account
    const clicks = await Promise.all([go(moving.id, work.id), go(moving.id, work.id)]);
    assert.deepEqual(clicks.map(({ status, body }) => [status, body.switching.phase]), [[200, "switching"], [200, "switching"]]);
    moving.term.type("lost on the way"); // typed at nobody
    const moved = await phaseIs(moving.id, "opened");
    assert.equal(isAlive(before.old), false);
    assert.deepEqual([moved.account, moved.switching!.from, moved.switching!.to, moved.status], [work.id, "claude", work.id, "running"]);
    assert.match(moved.command, new RegExp(`claude --resume ${conversation} --dangerously-skip-permissions --model fake-opus-4-1$`));
    for (const field of ["id", "name", "cwd", "createdAt", "place", "project", "git", "tmux", "profileId"] as const) assert.deepEqual(moved[field], before.record[field], field);

    // the page that was open all along shows Claude's own question, with the other folder behind it
    await shows(moving, "This session belongs to another account");
    await until(() => agentPid(moving.id) > 0, "the new process");
    assert.equal(folderOf(agentPid(moving.id)), work.folder);
    const copies = conversations().length;
    moving.term.type("3");
    await until(() => conversations().length > copies, "the copy");
    await until(() => moving.term.output().slice(moving.term.output().lastIndexOf("another account")).includes(remember), "the conversation on the screen");
    assert.ok(!moving.screen().includes("lost on the way"));
    await say(moving, goOn);
    const after = await now(moving.id);
    assert.deepEqual([after.switching, after.account], [null, work.id]);
    const copy = conversations().find((name) => readFileSync(join(home, ".claude/projects", name), "utf8").includes(goOn))!;
    assert.ok(readFileSync(join(home, ".claude/projects", copy), "utf8").includes(remember), "the conversation goes on");
    assert.ok(!copy.includes(conversation), "in a copy");

    // the other two: same process, same account, same screen
    assert.deepEqual([quiet, busy].map(({ id }) => agentPid(id)), before.agents);
    for (const { id } of [quiet, busy]) assert.deepEqual([(await now(id)).account, (await now(id)).status, folderOf(agentPid(id))], ["claude", "running", null]);
    assert.equal(quiet.screen(), before.quietScreen);
    assert.ok((await check(busy.id)).working, "still in the middle of its turn");
    assert.deepEqual(folders.map(besides), before.folders);
    const next = await server.api("POST", "/sessions", { command: "claude", cwd: join(home, "work") });
    assert.equal(next.body.account, "claude");

    // and back again, with the id of the copy
    assert.equal((await go(moving.id, "claude")).status, 200);
    const home2 = await phaseIs(moving.id, "opened");
    assert.match(home2.command, new RegExp(`--resume ${/([^/]+)\.jsonl$/.exec(copy)![1]}`));
    await until(() => agentPid(moving.id) > 0, "the new process");
    assert.equal(folderOf(agentPid(moving.id)), null);
    for (const id of [moving.id, quiet.id, busy.id, next.body.id]) await server.api("POST", `/sessions/${id}/kill`);
  });
}

test("in the middle of a turn it waits for the end; that can be called off, and survives a restart", async () => {
  const seen = await launch();
  await say(seen, "hello");
  seen.term.type("a long one\r");
  await until(async () => (await check(seen.id)).working, "it to be working");
  const pid = agentPid(seen.id);
  assert.equal((await go(seen.id, work.id, "turn-end")).body.switching.phase, "waiting");
  const off = await server.api("DELETE", `/sessions/${seen.id}/switch`);
  assert.deepEqual([off.status, off.body.switching, off.body.account], [200, null, "claude"]);

  assert.equal((await go(seen.id, work.id, "turn-end")).body.switching.phase, "waiting");
  await server.close();
  server = await start();
  assert.deepEqual([(await now(seen.id)).switching?.phase, agentPid(seen.id)], ["waiting", pid]);
  const again = await look(seen.id);
  await phaseIs(seen.id, "opened", 40_000);
  assert.equal(isAlive(pid), false);
  again.term.type("3");
  await shows(again, "a long one");
  await server.api("POST", `/sessions/${seen.id}/kill`);
});

test("an account whose folder goes away during the wait: it says so, and Claude's own end later is an ordinary one", async () => {
  const gone: Account = (await server.api("POST", "/accounts", { cli: "claude", name: "Gone", share: true })).body;
  const seen = await launch();
  await say(seen, "hello");
  seen.term.type("tell me more\r");
  await until(async () => (await check(seen.id)).working, "it to be working");
  assert.equal((await go(seen.id, gone.id, "turn-end")).body.switching.phase, "waiting");
  assert.equal((await server.api("DELETE", `/accounts/${gone.id}`)).status, 409, "a session is about to go there");
  rmSync(gone.folder!, { recursive: true });
  const failed = await phaseIs(seen.id, "failed", 40_000);
  assert.deepEqual([failed.status, failed.account], ["running", "claude"]);
  assert.match(failed.switching!.reason!, /folder is gone/);
  seen.term.type("/exit\r");
  await until(async () => (await now(seen.id)).status === "exited", "it to end");
  assert.equal((await now(seen.id)).switching, null);
  assert.equal((await server.api("DELETE", `/accounts/${gone.id}`)).status, 204);
});

test("what it paints because its size changed is not a turn", async () => {
  const seen = await launch();
  await say(seen, "hello");
  await server.close();
  server = await start(); // (so that nobody has typed lately)
  const again = await look(seen.id);
  const before = (await now(seen.id)).lastOutputAt;
  again.term.resize(60, 20);
  await until(async () => (await now(seen.id)).lastOutputAt !== before, "it to paint again");
  for (let i = 0; i < 10; i++) assert.equal((await check(seen.id)).working, false);
  await server.api("POST", `/sessions/${seen.id}/kill`);
});

test("right away, in the middle of a turn: what was asked is in the conversation that is opened", async () => {
  const seen = await launch();
  await say(seen, "hello stubborn");
  seen.term.type("another long one\r");
  await until(async () => (await check(seen.id)).working, "it to be working");
  await go(seen.id, work.id, "turn-end");
  assert.equal((await go(seen.id, work.id, "now")).body.switching.phase, "switching", "no more waiting");
  // the old one takes its time to end: nobody can stop it half way, and the server may be restarted meanwhile
  assert.equal((await server.api("DELETE", `/sessions/${seen.id}/switch`)).status, 409);
  assert.equal((await go(seen.id, "claude")).status, 409);
  const pid = agentPid(seen.id);
  assert.ok(isAlive(pid));
  await server.close();
  server = await start();
  assert.equal((await now(seen.id)).switching?.phase, "switching");
  const again = await look(seen.id);
  const moved = await phaseIs(seen.id, "opened");
  assert.deepEqual([moved.status, moved.account, isAlive(pid)], ["running", work.id, false]);
  again.term.type("3");
  await shows(again, "another long one");
  await server.api("POST", `/sessions/${seen.id}/kill`);
});

test("what ran in the background is named, and ends with the old Claude", async () => {
  const seen = await launch();
  await say(seen, "something in the background");
  const { background } = await check(seen.id);
  assert.deepEqual(background, ["sleep 300"]);
  const tree = (await growTree(new Map(), [agentPid(seen.id)], process.env))!;
  assert.ok(tree.size >= 2);
  await go(seen.id, work.id);
  await phaseIs(seen.id, "opened");
  assert.deepEqual([...tree.keys()].filter(isAlive), []);
  assert.equal((await check(seen.id)).background, null);
  await server.api("POST", `/sessions/${seen.id}/kill`);
});

for (const tmux of [false, true]) {
  test(`a new start that fails says so, and it opens again where it was${tmux ? ", inside tmux" : ""}`, { skip: tmux && noTmux }, async () => {
    const seen = tmux ? await inTmux(() => launch()) : await launch();
    await say(seen, "an unmovable thing");
    await go(seen.id, work.id);
    const failed = await phaseIs(seen.id, "failed");
    const ended = await until(async (): Promise<Session | null> => ((await now(seen.id)).status === "exited" ? now(seen.id) : null), "it to have ended");
    assert.deepEqual([ended.account, failed.switching!.from], ["claude", "claude"]);
    assert.equal(ended.switching!.reason, "Claude closed again on Work before anything was said there (exit code 1).");

    const clicks = await Promise.all([server.api("POST", `/sessions/${seen.id}/switch/back`), server.api("POST", `/sessions/${seen.id}/switch/back`)]);
    assert.deepEqual(clicks.map(({ status }) => status), [200, 200]);
    const back = await until(async (): Promise<Session | null> => ((await now(seen.id)).switching === null ? now(seen.id) : null), "it to be back");
    assert.deepEqual([back.status, back.account, back.id], ["running", "claude", seen.id]);
    const again = await look(seen.id);
    await shows(again, "an unmovable thing");
    await until(() => agentPid(seen.id) > 0, "its process");
    assert.equal(folderOf(agentPid(seen.id)), null);
    await say(again, "still here");
    await server.api("POST", `/sessions/${seen.id}/kill`);
  });
}

test("inside tmux its session stays, with the window somebody opened next to it, also when the server is restarted in the middle", { skip: noTmux }, async () => {
  const tmux = (...args: string[]) => spawnSync(found.path!, args, { env: env(), encoding: "utf8", timeout: 5000 }).stdout.trim();
  const seen = await inTmux(() => launch());
  await say(seen, "hello stubborn");
  const name = `tdz-${seen.id}`;
  const before = tmux("list-sessions", "-F", "#{session_id} #{session_name} #{session_created}").split("\n").filter((line) => line.includes(name));
  tmux("new-window", "-d", "-t", `=${name}:`, "sleep 200");
  const windows = () => tmux("list-panes", "-s", "-t", `=${name}:`, "-F", "#{window_id} #{pane_id} #{pane_dead} #{pane_pid}").split("\n");
  const [pane, other] = windows();
  const pid = agentPid(seen.id);

  await go(seen.id, work.id);
  await server.close();
  server = await start();
  assert.ok(isAlive(pid), "it is still ending");
  const moved = await phaseIs(seen.id, "opened");
  assert.deepEqual([isAlive(pid), moved.tmux, moved.status], [false, { name, role: "launch" }, "running"]);
  assert.deepEqual(tmux("list-sessions", "-F", "#{session_id} #{session_name} #{session_created}").split("\n").filter((line) => line.includes(name)), before);
  const [paneNow, otherNow] = windows();
  assert.equal(otherNow, other);
  assert.equal(paneNow!.split(" ").slice(0, 3).join(" "), pane!.split(" ").slice(0, 3).join(" "));
  assert.notEqual(paneNow, pane);
  assert.equal(tmux("show-options", "-p", "-t", paneNow!.split(" ")[1]!), "", "nothing is left set on the pane");
  await until(() => agentPid(seen.id) > 0, "the new process");
  assert.equal(folderOf(agentPid(seen.id)), work.folder);

  // the same tmux session as a window only: nothing of TDZ's to open again
  tmux("new-session", "-d", "-s", "byhand", "cat");
  const attached = (await server.api("POST", "/tmux/attach", { name: "byhand" })).body as Session & { session?: Session };
  const window = attached.session ?? attached;
  assert.match((await check(window.id)).problem!, /did not start this one/);
  assert.equal((await go(window.id, work.id)).status, 409);
  tmux("kill-session", "-t", "=byhand");
  await server.api("POST", `/sessions/${seen.id}/kill`);
});

test("leaving Claude's question with Exit is a switch that failed, and not a lost session", async () => {
  const seen = await launch();
  await say(seen, "hello");
  await go(seen.id, work.id);
  await shows(seen, "belongs to another account");
  seen.term.type("1");
  const failed = await phaseIs(seen.id, "failed");
  assert.deepEqual([failed.status, failed.account], ["exited", "claude"]);
  assert.equal((await server.api("DELETE", `/sessions/${seen.id}/switch`)).body.switching, null);
  assert.equal((await server.api("POST", `/sessions/${seen.id}/switch/back`)).status, 409);
});

test("nothing said yet: it starts afresh in the other account; after /clear too", async () => {
  const seen = await launch();
  const { fresh } = await until(async (): Promise<SwitchCheck | null> => ((await check(seen.id)).problem === null ? check(seen.id) : null), "its id to be known");
  assert.equal(fresh, true);
  await go(seen.id, work.id);
  const moved = await phaseIs(seen.id, "opened");
  assert.ok(!moved.command.includes("--resume"), moved.command);
  await until(() => agentPid(seen.id) > 0, "the new process");
  assert.equal(folderOf(agentPid(seen.id)), work.folder);
  // (a new snapshot, and what comes after it)
  await until(() => seen.term.messages.filter((message) => message.t === "snapshot").length > 1 && seen.term.output().includes("for shortcuts"), "its first screen");
  await say(seen, "first words");
  assert.equal((await check(seen.id)).fresh, false);
  seen.term.type("/clear\r");
  await until(async () => (await check(seen.id)).fresh, "the new conversation to be known");
  await server.api("POST", `/sessions/${seen.id}/kill`);
});

test("what cannot be switched says why", async () => {
  const shell = (await server.api("POST", "/sessions", { command: "", cwd: home })).body as Session;
  assert.equal((await check(shell.id)).problem, "Only Claude Code sessions can be switched.");
  const odd = await launch("claude --dangerously-skip-permissions; true"); // (its first word is claude: with any other the stand-in would not take its place)
  await say(odd, "hello");
  assert.match((await check(odd.id)).problem!, /more than one start of claude/);
  assert.equal((await go(odd.id, work.id)).status, 409);

  await server.api("PATCH", "/settings", { hooks: { claude: false } });
  const silent = await launch();
  await server.api("PATCH", "/settings", { hooks: { claude: true } });
  assert.match((await check(silent.id)).problem!, /without TDZ's hooks/);
  assert.equal((await go(silent.id, work.id)).status, 409);

  const alone = await launch("claude", { account: apart.id });
  await until(async () => (await check(alone.id)).problem === null, "its id to be known");
  assert.deepEqual((await check(alone.id)).accounts.map(({ problem }) => problem), ["Apart keeps its conversations to itself.", "Apart keeps its conversations to itself."]);
  assert.equal((await go(alone.id, "claude")).status, 409);
  assert.equal((await go(alone.id, "nobody")).status, 400);
  assert.equal((await go(alone.id, apart.id)).status, 400);
  assert.equal((await now(alone.id)).switching, null);
  for (const id of [odd.id, shell.id, silent.id, alone.id]) await server.api("POST", `/sessions/${id}/kill`);
});
