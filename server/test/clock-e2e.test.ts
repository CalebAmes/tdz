// The clock end to end: real session hosts, the stand-in claude stopping on a limit and saying so through its
// hook, its usage read from it, and (where there is one) a real tmux on a private socket. The stand-in's limits
// reset after a second; that it is minutes later by then is only said to the server.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Session } from "../../shared/api.ts";
import { locateTmux } from "../src/tmux/locate.ts";
import { readAccount } from "../src/usage/read.ts";
import { openTerm, startTestServer, tempDir, until } from "./helpers.ts";
import type { TermClient, TestServer } from "./helpers.ts";

const found = await locateTmux({ configured: null, env: process.env });
const skip = found.path === null && "tmux is not installed";

const MINUTE = 60_000;
const socketDir = tempDir();
const env = { ...process.env, TMUX: undefined, TMUX_PANE: undefined, TMUX_TMPDIR: socketDir, SHELL: "/bin/sh", CLAUDE_CONFIG_DIR: undefined, FAKE_AGENT_SPEED: "3", FAKE_AGENT_SEED: "calm", FAKE_AGENT_HOME: join(socketDir, "fake-agent") };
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

before(async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => probe.once("listening", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  server = await startTestServer({ config: { TDZ_PORT: String(port), ...(found.path ? { TDZ_TMUX: found.path } : {}) }, env, usage: { read: readAccount, now }, clock: { now, tickMs: 200 } });
  work = join(server.home, "work");
  mkdirSync(work, { recursive: true });
  await server.api("PATCH", "/settings", { autoContinue: true, tmux: false });
});
after(async () => {
  if (!skip) tmux("kill-server");
  await server.destroy();
  rmSync(socketDir, { recursive: true, force: true });
});

const sessionOf = async (id: string): Promise<Session> => (await server.api("GET", `/sessions/${id}`)).body;
const clockIs = (id: string, state: string | null, reason: string | null = null) =>
  until(async () => {
    const { clock } = await sessionOf(id);
    return (clock?.state ?? null) === state && (state === null || clock?.reason === reason);
  }, `the clock to be ${state} ${reason ?? ""}`, 20_000);

type Running = { id: string; term: TermClient; shows(text: string): Promise<unknown>; screen(): string };
async function launch(command = "claude"): Promise<Running> {
  const res = await server.api("POST", "/sessions", { command, cwd: work, cols: 90, rows: 30 });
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
const echo = "> continue working";

test("the limit is noticed through the hook, and the message sent after the reset", async () => {
  const agent = await launch();
  await limited(agent, "limit 4s", "set");
  const { clock, attention } = await sessionOf(agent.id);
  assert.deepEqual([clock?.auto, clock?.limit?.name, clock?.limit?.session], [true, "Session", true]);
  assert.match(attention?.message ?? "", /^You've hit your session limit/);
  await until(() => Date.now() > Date.parse(clock!.limit!.resetsAt!), "the reset");
  assert.ok(!agent.screen().includes(echo));
  muchLater();
  await agent.shows(echo);
  await clockIs(agent.id, null);
  await agent.term.close();
});

test("the limit's menu: nothing is pressed in it", async () => {
  const agent = await launch();
  await limited(agent, "limit 4s menu", "set");
  await agent.shows("Stop and wait");
  muchLater();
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

test("in tmux: into the pane of the agent, whatever pane is shown by then", { skip }, async () => {
  ahead = 0;
  await server.api("PATCH", "/settings", { tmux: true });
  const agent = await launch();
  await server.api("PATCH", "/settings", { tmux: false });
  await limited(agent, "limit 4s", "set");
  const { tmux: made } = await sessionOf(agent.id);
  tmux("split-window", "-t", made!.name, "cat");
  muchLater();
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
