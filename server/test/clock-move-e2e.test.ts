// A session that stops on a usage limit and is moved to another account, end to end: real session hosts, two accounts of the
// stand-in claude with a usage of their own, and (where there is one) a real tmux on a private socket.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Account, Session } from "../../shared/api.ts";
import { locateTmux } from "../src/tmux/locate.ts";
import { readAccount } from "../src/usage/read.ts";
import { openTerm, startTestServer, tempDir, until } from "./helpers.ts";
import type { TermClient, TestServer } from "./helpers.ts";

const found = await locateTmux({ configured: null, env: process.env });
const noTmux = found.path === null && "tmux is not installed";

const socketDir = tempDir();
const dataDir = tempDir();
const home = `${dataDir}-home`;
const env = { ...process.env, TMUX: undefined, TMUX_PANE: undefined, TMUX_TMPDIR: socketDir, SHELL: "/bin/sh", CLAUDE_CONFIG_DIR: undefined, CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: undefined, FAKE_AGENT_SPEED: "3", FAKE_AGENT_SEED: "calm", FAKE_AGENT_HOME: join(socketDir, "fake-agent"), FAKE_AGENT_PROJECTS: "1", HOME: home };
const tmux = (...args: string[]) => spawnSync(found.path!, ["-u", ...args], { env, encoding: "utf8", timeout: 5000 }).stdout.trim();

let ahead = 0;
const now = () => Date.now() + ahead;
let server: TestServer;
let other: Account;
let port = 0;
const start = (readDelayMs = 0) =>
  startTestServer({
    dataDir, home, env, closeStepMs: 1500,
    config: { TDZ_PORT: String(port), ...(found.path ? { TDZ_TMUX: found.path } : {}) },
    usage: { read: async (...args) => (await new Promise((resolve) => setTimeout(resolve, readDelayMs)), readAccount(...args)), now },
    clock: { now, tickMs: 200, stoppedMs: 1000, standMs: 300, movedMs: 500 },
  });
const restart = async (readDelayMs = 0) => {
  await server.close();
  server = await start(readDelayMs);
};

before(async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => probe.once("listening", resolve));
  port = (probe.address() as AddressInfo).port;
  await new Promise((resolve) => probe.close(resolve));
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  mkdirSync(join(home, "work"), { recursive: true });
  mkdirSync(env.FAKE_AGENT_HOME, { recursive: true });
  server = await start();
  other = (await server.api("POST", "/accounts", { cli: "claude", name: "Other", share: true })).body;
  await server.api("PATCH", "/settings", { autoContinue: true, autoSwitch: true, tmux: false });
});
after(async () => {
  if (!noTmux) tmux("kill-server");
  await server.destroy();
  for (const dir of [socketDir, home]) rmSync(dir, { recursive: true, force: true });
});

const sessionOf = async (id: string): Promise<Session> => (await server.api("GET", `/sessions/${id}`)).body;
async function sessionIs(id: string, what: string, test: (session: Session) => unknown, ms = 25_000) {
  await until(async () => test(await sessionOf(id)), what, ms).catch(async (err: Error) => {
    const { account, status, attention, clock, switching, moved } = await sessionOf(id);
    assert.fail(`${err.message}: ${JSON.stringify({ account, status, attention, clock, switching, moved })}`);
  });
}
/** What each account says of itself: a scene of the stand-in's (in the normal one they have room), or a limit that is used up. */
const limitFile = (account: "claude" | "other") => join(account === "claude" ? env.FAKE_AGENT_HOME : other.folder!, "limit.json");
const usageFile = () => join(other.folder!, "usage");
function afresh() {
  ahead = 0;
  for (const file of [limitFile("claude"), limitFile("other")]) rmSync(file, { force: true });
  writeFileSync(usageFile(), "normal"); // (signed in)
}
const usedUp = (account: "claude" | "other", resetsInMs: number, again: number | null = null) => writeFileSync(limitFile(account), JSON.stringify({ kind: "session", resetsAt: Date.now() + resetsInMs, again }));

type Running = { id: string; term: TermClient; shows(text: string): Promise<unknown>; screen(): string; typed(): boolean };
async function launch(cols = 90, rest: object = {}): Promise<Running> {
  const res = await server.api("POST", "/sessions", { command: "claude", cwd: join(home, "work"), cols, rows: 30, ...rest });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const agent = await watch(res.body.id);
  await agent.shows("for shortcuts");
  return agent;
}
async function watch(id: string): Promise<Running> {
  const term = await openTerm(server, id);
  const first = (await term.waitFor("snapshot")).data;
  const screen = () => first + term.output();
  return { id, term, screen, shows: (text) => until(() => screen().includes(text), `"${text}" on the screen`, 20_000), typed: () => screen().includes("> continue working") };
}
/** How often the message is in the conversation it is in now; it is saved with the end of its turn. */
async function sent({ id }: Running): Promise<number> {
  const conversation = /--resume (\S+)/.exec((await sessionOf(id)).command)?.[1];
  const projects = join(home, ".claude", "projects");
  const file = readdirSync(projects, { recursive: true, encoding: "utf8" }).find((name) => name.endsWith(`${conversation}.jsonl`));
  return file === undefined ? 0 : readFileSync(join(projects, file), "utf8").split('"continue working"').length - 1;
}
/** It is in the other account, and was told to go on, once. */
async function wentOn(agent: Running, to = other.id) {
  await sessionIs(agent.id, "the message to be sent in the other account", ({ account, clock, moved }) => account === to && clock === null && moved?.to === to);
  await until(async () => (await sent(agent)) > 0, "the message in the conversation");
}
const kill = (...agents: Running[]) => Promise.all(agents.map(async ({ id, term }) => (await term.close(), server.api("POST", `/sessions/${id}/kill`))));

for (const inTmux of [false, true]) {
  for (const cols of [90, 51]) {
    test(`it stops, moves and goes on${inTmux ? ", in tmux" : ""}, ${cols} columns wide; then it stays there`, { skip: inTmux && noTmux }, async () => {
      afresh();
      await server.api("PATCH", "/settings", { tmux: inTmux });
      const agent = await launch(cols);
      await server.api("PATCH", "/settings", { tmux: false });
      const before = await sessionOf(agent.id);
      assert.equal(before.tmux !== null, inTmux);
      const second = await openTerm(server, agent.id); // (another tab)
      agent.term.type("limit 8s\r");
      await wentOn(agent);
      const after = await sessionOf(agent.id);
      assert.deepEqual([after.moved?.from, after.profileId, after.name, after.cwd], ["claude", before.profileId, before.name, before.cwd]);
      assert.match(after.command, /--resume/);
      await until(() => second.output().includes("> continue working"), "the same in the other tab");
      assert.ok(!/another account|Resume this/.test(agent.screen()));
      ahead = 10 * 60_000; // the first account has reset
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const later = await sessionOf(agent.id);
      assert.deepEqual([later.account, later.clock, await sent(agent)], [other.id, null, 1]);
      assert.equal((await server.api("GET", "/settings")).body.defaultAccounts?.claude ?? "claude", "claude");
      const next = await launch();
      assert.equal((await sessionOf(next.id)).account, "claude", "new sessions start where they did");
      await second.close();
      await kill(agent, next);
    });
  }
}

test("the limit's menu, and its own wait: neither keeps it, and nothing is pressed", async () => {
  for (const word of ["menu", "wait"]) {
    afresh();
    const agent = await launch();
    agent.term.type(`limit 5m ${word}\r`);
    await wentOn(agent);
    assert.ok(!agent.screen().includes("spent money"));
    await kill(agent);
  }
});

test("a command of it runs in the background: it stays and says so; the button does it by hand", async () => {
  afresh();
  const agent = await launch();
  agent.term.type("background hello\r");
  await sessionIs(agent.id, "the end of its turn", ({ attention }) => attention?.kind === "turn-done");
  agent.term.type("limit 5m\r");
  await sessionIs(agent.id, "it to say that it stays", ({ clock }) => clock?.stays);
  const { clock, account } = await sessionOf(agent.id);
  assert.deepEqual([clock?.state, clock?.auto, account], ["set", true, "claude"]);
  assert.equal((await server.api("POST", `/sessions/${agent.id}/switch`, { account: other.id, when: "now" })).status, 200);
  await sessionIs(agent.id, "the switch", ({ switching }) => switching?.phase === "opened");
  await sessionIs(agent.id, "the clock to go", ({ clock }) => clock === null);
  assert.equal(agent.typed(), false, "by hand, nothing is sent");
  await kill(agent);
});

for (const word of ["reask", "recap"]) {
  test(`Claude Code asks something when it is opened again (${word}): the person is told, nothing is typed until it is answered`, async () => {
    afresh();
    const agent = await launch();
    agent.term.type(`${word} limit 5m\r`);
    await sessionIs(agent.id, "it to need the person", ({ account, attention }) => account === other.id && attention?.kind === "needs-input");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.deepEqual([agent.typed(), (await sessionOf(agent.id)).clock?.state], [false, "set"]);
    await restart();
    const again = await watch(agent.id);
    await sessionIs(agent.id, "it to need the person still", ({ attention }) => attention?.kind === "needs-input");
    again.term.type("\r");
    await wentOn(again);
    assert.equal((await sessionOf(agent.id)).attention?.kind === "needs-input", false);
    await kill(again);
  });
}

test("the other account is used up with the first prompt there: it stays there, and goes back only when the first one has reset", async () => {
  afresh();
  usedUp("other", -1000, 5 * 60_000); // (it says that it has room, and uses that up with the first prompt)
  const agent = await launch();
  agent.term.type("limit 2m\r");
  await wentOn(agent);
  await sessionIs(agent.id, "the second limit", ({ clock }) => clock?.state === "set");
  const { clock } = await sessionOf(agent.id);
  const { resetsAt } = JSON.parse(readFileSync(limitFile("claude"), "utf8")) as { resetsAt: number };
  assert.ok(Math.abs(Date.parse(clock!.at!) - resetsAt - 60_000) < 1000, "a minute after the reset of the first");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.deepEqual([(await sessionOf(agent.id)).account, await sent(agent)], [other.id, 1]);
  await kill(agent);
});

test("signed out, unreadable or nearly used up: it stays, and waits as it does", async () => {
  for (const scene of ["signed-out", "broken", "high"]) {
    afresh();
    writeFileSync(usageFile(), scene);
    const agent = await launch();
    agent.term.type("limit 5m\r");
    await sessionIs(agent.id, "the clock", ({ clock }) => clock?.state === "set" && clock.limit?.resetsAt);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const { account, clock, switching } = await sessionOf(agent.id);
    assert.deepEqual([account, clock?.auto, switching], ["claude", true, null], scene);
    await kill(agent);
  }
});

test("a conversation that does not open in the other account: nothing is sent, and it opens where it was", async () => {
  afresh();
  const agent = await launch();
  agent.term.type("unmovable limit 5m\r");
  await sessionIs(agent.id, "the switch to fail", ({ switching }) => switching?.phase === "failed");
  const failed = await sessionOf(agent.id);
  assert.deepEqual([failed.account, failed.clock, agent.typed()], ["claude", null, false]);
  assert.equal((await server.api("POST", `/sessions/${agent.id}/switch/back`)).status, 200);
  await sessionIs(agent.id, "it to run again", ({ status }) => status === "running");
  const back = await watch(agent.id);
  await back.shows("unmovable");
  back.term.type("hello again\r");
  await back.shows("hit your session limit");
  await sessionIs(agent.id, "the clock", ({ clock }) => clock?.state === "set");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.deepEqual([(await sessionOf(agent.id)).account, (await sessionOf(agent.id)).switching], ["claude", null], "the same reset does not move it again");
  await kill(back);
});

test("restarts of the server: before, during and after the switch", async () => {
  // before: the accounts are still being asked
  afresh();
  await restart(4000);
  let agent = await launch();
  agent.term.type("limit 5m\r");
  await agent.shows("hit your session limit");
  await sessionIs(agent.id, "the clock", ({ clock }) => clock !== null);
  await restart();
  agent = await watch(agent.id);
  await wentOn(agent);
  await kill(agent);

  // during: the old one takes its time to end
  afresh();
  agent = await launch();
  agent.term.type("stubborn limit 5m\r");
  await sessionIs(agent.id, "the switch to begin", ({ switching }) => switching?.phase === "switching");
  await restart();
  agent = await watch(agent.id);
  assert.equal(agent.typed(), false);
  await wentOn(agent);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(await sent(agent), 1);
  await kill(agent);
});

test("two sessions of one account: both move, one after the other", async () => {
  afresh();
  const agents = [await launch(), await launch()];
  usedUp("claude", 5 * 60_000); // (before either of them asks anything)
  for (const agent of agents) agent.term.type("hello\r");
  await until(async () => {
    const both = await Promise.all(agents.map(({ id }) => sessionOf(id)));
    assert.ok(both.filter(({ switching }) => switching?.phase === "switching").length < 2, "one at a time");
    ahead += 100; // (the pause between two messages to one account goes by faster; not so fast that the limits are over)
    return both.every(({ account, clock }) => account === other.id && clock === null);
  }, "both to be there", 30_000);
  await until(async () => (await Promise.all(agents.map(sent))).every((times) => times === 1), "both messages");
  await kill(...agents);
});

test("for one session only, and the choice stays with it: a switch, a restart of the session and of the server", async () => {
  afresh();
  await server.api("PATCH", "/settings", { autoSwitch: false });
  const [agent, plain] = [await launch(), await launch()];
  const choose = (body: object) => server.api("PATCH", `/sessions/${agent.id}/limit`, body);
  assert.deepEqual((await choose({ autoSwitch: true })).body.atLimit, { autoSwitch: true, autoContinue: null });
  assert.deepEqual([(await choose({ autoSwitch: "yes" })).status, (await server.api("PATCH", "/sessions/nosuchthing/limit", { autoSwitch: true })).status], [400, 404]);
  agent.term.type("limit 5m\r");
  await wentOn(agent);
  await restart();
  assert.deepEqual((await sessionOf(agent.id)).atLimit, { autoSwitch: true, autoContinue: null });
  const theirs = await watch(plain.id);
  theirs.term.type("hello\r");
  await sessionIs(plain.id, "the clock of the one that follows the default", ({ clock }) => clock?.state === "set");
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal((await sessionOf(plain.id)).account, "claude");
  await server.api("POST", `/sessions/${agent.id}/kill`);
  await sessionIs(agent.id, "its end", ({ status }) => status === "exited");
  const { id, atLimit } = (await server.api("POST", `/sessions/${agent.id}/restart`)).body as Session;
  assert.deepEqual(atLimit, { autoSwitch: true, autoContinue: null });
  // back to what the default says: it follows that again
  assert.deepEqual((await server.api("PATCH", `/sessions/${id}/limit`, { autoSwitch: false })).body.atLimit, { autoSwitch: null, autoContinue: null });
  await server.api("PATCH", "/settings", { autoSwitch: true });
  for (const one of [agent.id, plain.id, id]) await server.api("POST", `/sessions/${one}/kill`);
});

test("a tmux session TDZ is merely attached to is not moved", { skip: noTmux }, async () => {
  afresh();
  tmux("new-session", "-d", "-s", "theirs", "-x", "90", "-y", "30", "-c", join(home, "work"), join(process.cwd().replace(/\/server$/, ""), "fake-agent/bin/claude"));
  const attached = await watch((await server.api("POST", "/tmux/attach", { name: "theirs", cols: 90, rows: 30 })).body.id);
  await attached.shows("for shortcuts");
  attached.term.type("limit 5m\r");
  await attached.shows("hit your session limit");
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const { switching, moved } = await sessionOf(attached.id);
  assert.deepEqual([switching, moved], [null, null]);
  assert.equal((await server.api("POST", `/sessions/${attached.id}/switch`, { account: other.id, when: "now" })).status, 409);
});
