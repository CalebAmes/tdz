// The clock end to end: real session hosts, the stand-in claude stopping on a limit and saying so through its
// hook, its usage read from it, and (where there is one) a real tmux on a private socket. The stand-in's limits
// reset after a second; that it is minutes later by then is only said to the server.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Session } from "../../shared/api.ts";
import { look } from "../../host/src/client.ts";
import { locateTmux } from "../src/tmux/locate.ts";
import { readAccount } from "../src/usage/read.ts";
import { openTerm, startTestServer, tempDir, until } from "./helpers.ts";
import type { TermClient, TestServer } from "./helpers.ts";

const found = await locateTmux({ configured: null, env: process.env });
const skip = found.path === null && "tmux is not installed";

const MINUTE = 60_000;
const socketDir = tempDir();
const dataDir = tempDir();
const env = { ...process.env, TMUX: undefined, TMUX_PANE: undefined, TMUX_TMPDIR: socketDir, SHELL: "/bin/sh", CLAUDE_CONFIG_DIR: undefined, FAKE_AGENT_SPEED: "3", FAKE_AGENT_SEED: "calm", FAKE_AGENT_HOME: join(socketDir, "fake-agent"), FAKE_AGENT_PROJECTS: "1", HOME: `${dataDir}-home` };
const tmux = (...args: string[]) => spawnSync(found.path!, ["-u", ...args], { env, encoding: "utf8", timeout: 5000 }).stdout.trim();
/** What the nth pane of a tmux session shows (by tmux's id: what the first one is numbered is the person's to choose). */
const paneText = (name: string, n: number) => tmux("capture-pane", "-p", "-t", tmux("list-panes", "-s", "-t", name, "-F", "#{pane_id}").split("\n")[n]!);

let ahead = 0;
/** Some minutes after a reset, and later than any message that went out before. */
let minutes = 0;
const muchLater = () => (ahead = (minutes += 2) * MINUTE);
const now = () => Date.now() + ahead;
let server: TestServer;
let work: string;
let port = 0;
const start = () => startTestServer({ dataDir, home: `${dataDir}-home`, config: { TDZ_PORT: String(port), ...(found.path ? { TDZ_TMUX: found.path } : {}) }, env, closeStepMs: 1500, usage: { read: readAccount, now }, clock: { now, tickMs: 200, stoppedMs: 1000 } });

before(async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => probe.once("listening", resolve));
  port = (probe.address() as AddressInfo).port;
  await new Promise((resolve) => probe.close(resolve));
  server = await start();
  work = join(server.home, "work");
  mkdirSync(work, { recursive: true });
  await server.api("PATCH", "/settings", { autoContinue: true, tmux: false });
});
after(async () => {
  if (!skip) tmux("kill-server");
  await server.destroy();
  for (const dir of [socketDir, `${dataDir}-home`]) rmSync(dir, { recursive: true, force: true });
});

const sessionOf = async (id: string): Promise<Session> => (await server.api("GET", `/sessions/${id}`)).body;
const clockIs = (id: string, state: string | null, reason: string | null = null) =>
  until(async () => {
    const { clock } = await sessionOf(id);
    return (clock?.state ?? null) === state && (state === null || clock?.reason === reason);
  }, `the clock to be ${state} ${reason ?? ""}`, 20_000);

type Running = { id: string; term: TermClient; shows(text: string): Promise<unknown>; screen(): string };
async function launch(command = "claude", cols = 90): Promise<Running> {
  const res = await server.api("POST", "/sessions", { command, cwd: work, cols, rows: 30 });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return watch(res.body.id);
}
async function watch(id: string): Promise<Running> {
  const term = await openTerm(server, id);
  const first = (await term.waitFor("snapshot")).data;
  const screen = () => first + term.output();
  return { id, term, screen, shows: (text) => until(() => screen().includes(text), `"${text}" on the screen`, 20_000) };
}
/** Sends a prompt that runs into a limit, and makes it some minutes after the reset once that is known. */
async function limited(agent: Running, prompt: string, state: string) {
  ahead = 0;
  await agent.shows("for shortcuts");
  agent.term.type(prompt + "\r");
  await agent.shows("hit your session limit");
  await clockIs(agent.id, state);
}
/** Lets the limit reset, and some minutes go by. */
async function pastReset({ id }: Running) {
  const resetsAt = Date.parse((await sessionOf(id)).clock!.limit!.resetsAt!);
  await until(() => Date.now() > resetsAt, "the reset", 20_000);
  muchLater();
}
const echo = "> continue working";

test("the limit is noticed through the hook, and the message sent after the reset", async () => {
  const agent = await launch();
  await limited(agent, "limit 4s", "set");
  const { clock, attention } = await sessionOf(agent.id);
  assert.deepEqual([clock?.auto, clock?.limit?.name, clock?.limit?.session], [true, "Session", true]);
  assert.match(attention?.message ?? "", /^You've hit your session limit/);
  assert.ok(!agent.screen().includes(echo));
  await pastReset(agent);
  await agent.shows(echo);
  await clockIs(agent.id, null);
  await agent.term.close();
});

test("the limit's menu: nothing is pressed in it", async () => {
  const agent = await launch();
  await limited(agent, "limit 4s menu", "set");
  await agent.shows("Stop and wait");
  await pastReset(agent);
  await clockIs(agent.id, "unsent", "asking");
  assert.ok(!/continue working|spent money/.test(agent.screen()));
  await agent.term.close();
});

test("claude waits and continues by itself: one prompt, and it is not ours", async () => {
  const agent = await launch();
  await limited(agent, "limit 4s wait", "claude");
  await agent.shows("Continuing automatically at");
  await agent.shows("> Continue the task");
  await clockIs(agent.id, null);
  muchLater();
  await server.api("GET", "/sessions");
  assert.ok(!agent.screen().includes(echo));
  await agent.term.close();
});

test("without the hook it is read off the screen", async () => {
  await server.api("PATCH", "/settings", { hooks: { claude: false } });
  const agent = await launch();
  await server.api("PATCH", "/settings", { hooks: { claude: true } });
  assert.ok(!existsSync(join(dataDir, "sessions", agent.id, "claude-settings.json")));
  await limited(agent, "limit 8s", "set");
  const { clock, attention } = await sessionOf(agent.id);
  assert.deepEqual([clock?.auto, clock?.limit?.name, attention], [true, "Session", null]);
  await pastReset(agent);
  await agent.shows(echo);
  await clockIs(agent.id, null);
  await agent.term.close();
});

test("the server is down across the reset: a little late is sent, much too late is not", async () => {
  const [agent, other] = [await launch(), await launch()];
  await limited(agent, "limit 6s", "set");
  other.term.type("limit\r");
  await clockIs(other.id, "set");
  const resetsAt = Date.parse((await sessionOf(agent.id)).clock!.limit!.resetsAt!);
  await server.close();
  await until(() => Date.now() > resetsAt, "the reset", 20_000);
  muchLater();
  server = await start();
  const both = () => Promise.all([agent, other].map(({ id }) => sessionOf(id)));
  const [sent] = await until(async () => {
    const free = (await both()).filter(({ clock }) => clock === null);
    return free.length === 1 ? free : null;
  }, "one of them to get its message", 20_000);
  assert.ok((await watch(sent!.id)).screen().includes(echo));
  await server.close();
  ahead = (minutes + 45) * MINUTE; // (the other one was waiting for its turn: sessions of one account go one by one)
  server = await start();
  const left = [agent, other].find(({ id }) => id !== sent!.id)!;
  await clockIs(left.id, "unsent", "missed");
  assert.ok(!(await watch(left.id)).screen().includes(echo));
});

// In the width of a phone the row under the box is cut off: "⏵⏵ accept edits on · 1 background task · esc to …"
for (const inTmux of [false, true]) {
  test(`in 51 columns${inTmux ? ", in tmux" : ""}: working, waiting by itself, stopped and idle are told apart`, { skip: inTmux && skip }, async () => {
    const message = (id: string) => server.api("PUT", `/sessions/${id}/clock`, { afterMs: 0, message: "hello there" });
    const goOn = (id: string, done: (session: Session) => boolean) =>
      until(async () => {
        ahead += 5000;
        return done(await sessionOf(id));
      }, "the clock to go on", 30_000);
    await server.api("PATCH", "/settings", { tmux: inTmux });
    const agent = await launch("claude", 51);
    await server.api("PATCH", "/settings", { tmux: false });
    assert.equal((await sessionOf(agent.id)).tmux !== null, inTmux);
    ahead = 0;
    await agent.shows("for shortcuts");
    agent.term.type("\x1b[Z");
    await agent.shows("accept edits on");

    agent.term.type("background long\r");
    /** Ends the turn about this, which may be asking something by then. */
    const end = (what: string) => {
      let looks = 0; // (its prompt is on the screen a moment before the turn begins)
      return until(async () => {
        const { rows } = await look({ cols: 51, rows: 30, data: agent.screen() });
        const idle = agent.screen().includes(what) && rows.some((row) => row.endsWith("↓ to ma…"));
        looks = idle ? looks + 1 : 0;
        if (!idle) agent.term.type("\x1b");
        await new Promise((resolve) => setTimeout(resolve, 300));
        return looks === 3;
      }, `the end of the turn: ${what}`, 20_000);
    };
    await agent.shows("1 background task · esc to …");
    await agent.shows("⏺ "); // (its own "a prompt was sent" is through by then, which would take the clock off)
    assert.equal((await message(agent.id)).status, 200);
    await goOn(agent.id, ({ clock }) => clock?.state === "unsent");
    assert.equal((await sessionOf(agent.id)).clock?.reason, "working");
    await end("> background long");
    await message(agent.id);
    await goOn(agent.id, ({ clock }) => clock === null);
    await end("> hello there");

    await limited(agent, "limit 4s wait", "claude");
    await agent.shows("> Continue the task");
    await clockIs(agent.id, null);
    rmSync(join(env.FAKE_AGENT_HOME, "limit.json"), { force: true });
    await end("> Continue the task");
    agent.term.type("limit 4s\r");
    await clockIs(agent.id, "set");
    await pastReset(agent);
    await goOn(agent.id, ({ clock }) => clock === null);
    await agent.shows(echo);
    await agent.term.close();
  });
}

test("moved to another account while it waits: the clock goes, and Claude's own question gets nothing typed", async () => {
  ahead = 0;
  mkdirSync(join(server.home, ".claude", "projects"), { recursive: true });
  const other = (await server.api("POST", "/accounts", { cli: "claude", name: "Other", share: true })).body;
  const agent = await launch();
  await limited(agent, "reask limit 5m", "set");
  const switched = await server.api("POST", `/sessions/${agent.id}/switch`, { account: other.id, when: "now" });
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  await agent.shows("Resume this conversation?");
  await until(async () => (await sessionOf(agent.id)).switching?.phase === "opened", "the other account");
  await clockIs(agent.id, null);
  assert.equal((await sessionOf(agent.id)).account, other.id);

  // a message for a time of day, into that question: given up after a while
  assert.equal((await server.api("PUT", `/sessions/${agent.id}/clock`, { afterMs: 0, message: "hello there" })).status, 200);
  await until(async () => {
    ahead += 5000;
    return (await sessionOf(agent.id)).clock?.state === "unsent";
  }, "the message to be given up", 30_000);
  assert.ok(!agent.screen().includes("hello there"));
  // answered: now there is an input box, and it arrives
  agent.term.type("1");
  await until(() => agent.term.output().lastIndexOf("for shortcuts") > agent.term.output().lastIndexOf("Resume this conversation?"), "the conversation");
  await server.api("PUT", `/sessions/${agent.id}/clock`, { afterMs: 0, message: "hello there" });
  ahead += MINUTE;
  await agent.shows("> hello there");
  await clockIs(agent.id, null);
  await agent.term.close();
  rmSync(join(env.FAKE_AGENT_HOME, "limit.json")); // (so that the first account's limit is over)
});

test("in tmux: into the pane of the agent, whatever pane is shown by then", { skip }, async () => {
  ahead = 0;
  await server.api("PATCH", "/settings", { tmux: true });
  const agent = await launch();
  await server.api("PATCH", "/settings", { tmux: false });
  await limited(agent, "limit 4s", "set");
  const { tmux: made } = await sessionOf(agent.id);
  tmux("split-window", "-t", made!.name, "cat");
  await pastReset(agent);
  await until(() => paneText(made!.name, 0).includes(echo), "the message in the agent's pane", 20_000);
  assert.ok(!paneText(made!.name, 1).includes("continue"));
  await clockIs(agent.id, null);

  // a tmux session TDZ is merely attached to: by hand
  ahead = 0;
  tmux("new-session", "-d", "-s", "theirs", "-x", "90", "-y", "30", "-c", work, join(process.cwd().replace(/\/server$/, ""), "fake-agent/bin/claude"));
  const attached = await watch((await server.api("POST", "/tmux/attach", { name: "theirs", cols: 90, rows: 30 })).body.id);
  await attached.shows("for shortcuts");
  const set = await server.api("PUT", `/sessions/${attached.id}/clock`, { afterMs: 0, message: "hello; there;" });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  tmux("split-window", "-t", "theirs", "cat");
  muchLater();
  await until(() => paneText("theirs", 0).includes("> hello; there;"), "the message in their pane", 20_000);
  const shell = await server.api("PUT", `/sessions/${attached.id}/clock`, { afterMs: 0 });
  assert.deepEqual([shell.status, paneText("theirs", 1)], [409, ""], "no agent in the pane that is shown now");
  assert.deepEqual([(await server.api("DELETE", `/sessions/${attached.id}/clock`)).status, (await server.api("PUT", "/sessions/nosuchthing/clock", { afterMs: 0 })).status], [200, 404]);
});
