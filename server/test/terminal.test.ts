// End to end with real session hosts: a fake agent in a pseudo-terminal, watched over real WebSockets.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { isAlive, readState } from "../../host/src/client.ts";
import type { Session } from "../../shared/api.ts";
import { openEvents, openTerm, startTestServer, until } from "./helpers.ts";
import type { TestServer } from "./helpers.ts";

let server: TestServer;
let project: string;

before(async () => {
  server = await startTestServer();
  project = join(server.dataDir, "neon market"); // a space on purpose
  mkdirSync(project);
});
after(() => server.destroy());

const get = async (id: string): Promise<Session> => (await server.api("GET", `/sessions/${id}`)).body;
const ended = (id: string) =>
  until(async () => {
    const session = await get(id);
    return session.status === "exited" || session.status === "lost" ? session : null;
  }, "the session to end", 15_000);

test("a fake agent session from start to delete, with two viewers", async () => {
  const events = await openEvents(server);
  // The fake agent asks for permission after a random third of the prompts and then ignores typing; not in this test.
  assert.equal((await server.api("PATCH", "/profiles/claude", { command: "claude --dangerously-skip-permissions" })).status, 200);
  const created = await server.api("POST", "/sessions", { profileId: "claude", cwd: project, cols: 90, rows: 28 });
  assert.equal(created.status, 201);
  const session: Session = created.body;
  assert.equal(session.status, "running");
  assert.equal(session.fake, true);
  assert.equal(session.name, "claude · neon market");
  const listed = (id: string) => events.lists.at(-1)?.find((s) => s.id === id);
  await until(() => listed(session.id)?.status === "running", "the session on the events socket");

  // first viewer: the screen, then live output
  const a = await openTerm(server, session.id);
  const first = await a.waitFor("snapshot");
  assert.deepEqual([first.cols, first.rows], [90, 28]);
  assert.equal(first.session.id, session.id);
  // (keys typed before the agent has switched the terminal to raw mode would be line-edited by the kernel)
  await until(() => (first.data + a.output()).includes("for shortcuts"), "the agent's prompt");

  // typing a prompt produces an answer
  a.type("hello from the test\r");
  await a.waitForOutput(/hello from the test[^]*tokens/);
  await until(async () => (await get(session.id)).lastOutputAt !== null, "lastOutputAt");
  await until(() => listed(session.id)?.viewers === 1 && listed(session.id)?.lastOutputAt, "activity on the events socket");

  // second viewer: its snapshot already shows what happened before it came
  const b = await openTerm(server, session.id);
  const second = await b.waitFor("snapshot");
  assert.match(second.data, /hello from the test/);
  assert.equal(second.session.viewers, 2);
  await until(() => listed(session.id)?.viewers === 2, "two viewers on the events socket");

  // resize by A: both are told, B that it is not its own
  a.resize(80, 24);
  assert.deepEqual(await a.waitFor("resize"), { t: "resize", cols: 80, rows: 24, yours: true });
  assert.deepEqual(await b.waitFor("resize"), { t: "resize", cols: 80, rows: 24, yours: false });
  await until(() => listed(session.id)?.cols === 80, "the size on the events socket");

  // what B types, A sees
  b.type("typed by the second viewer");
  await a.waitForOutput("typed by the second viewer");

  // the terminal's own process is the agent — the shell that started it has been replaced
  const hostState = readState(join(server.dataDir, "sessions", session.id))!;
  const terminalProcess = execFileSync("ps", ["-o", "args=", "-p", String(hostState.childPid)], { encoding: "utf8" });
  assert.match(terminalProcess, /fake-agent/);
  assert.doesNotMatch(terminalProcess, /_tdz/);

  // polite stop: both get "exit", the record is settled, the host is gone
  const hostPid = hostState.hostPid;
  assert.equal((await server.api("POST", `/sessions/${session.id}/stop`)).status, 200);
  const exitA = await a.waitFor("exit");
  const exitB = await b.waitFor("exit");
  assert.deepEqual(exitA, exitB);
  const settled = await ended(session.id);
  assert.equal(settled.status, "exited");
  assert.deepEqual({ exitCode: settled.exitCode, signal: settled.signal }, { exitCode: exitA.exitCode, signal: exitA.signal });
  assert.ok(settled.exitCode !== null || settled.signal !== null);
  assert.ok(settled.exitedAt);
  await until(() => listed(session.id)?.status === "exited", "the exit on the events socket");
  await until(() => !isAlive(hostPid), "the host to be gone");
  assert.equal((await server.api("POST", `/sessions/${session.id}/stop`)).status, 409);
  await Promise.all([a.close(), b.close()]);

  // attaching to the ended session: its last screen, then "exit"; input goes nowhere
  const late = await openTerm(server, session.id);
  const final = await late.waitFor("snapshot");
  assert.match(final.data, /hello from the test/);
  assert.equal(final.session.status, "exited");
  assert.deepEqual(await late.waitFor("exit"), exitA);
  late.type("anyone there?\r");
  await late.close();

  // restart: a new session with the same name, folder and profile
  const restarted = await server.api("POST", `/sessions/${session.id}/restart`);
  assert.equal(restarted.status, 201);
  const next: Session = restarted.body;
  assert.notEqual(next.id, session.id);
  assert.deepEqual([next.name, next.cwd, next.profileId, next.status, next.cols, next.rows], [session.name, session.cwd, "claude", "running", 80, 24]);
  const c = await openTerm(server, next.id);
  await c.waitFor("snapshot");

  // delete: refused while running; afterwards the directory is gone
  assert.equal((await server.api("DELETE", `/sessions/${next.id}`)).status, 409);
  assert.equal((await server.api("DELETE", `/sessions/${session.id}`)).status, 204);
  assert.equal(existsSync(join(server.dataDir, "sessions", session.id)), false);
  await until(() => events.lists.at(-1) && !listed(session.id), "the deletion on the events socket");

  // kill now
  assert.equal((await server.api("POST", `/sessions/${next.id}/kill`)).status, 200);
  assert.deepEqual(await c.waitFor("exit"), { t: "exit", exitCode: null, signal: "SIGKILL" });
  assert.equal((await ended(next.id)).signal, "SIGKILL");
  await c.close();
  await events.close();
});

test("arguments reach the agent through the shell, and its exit code comes back", async () => {
  const session: Session = (await server.api("POST", "/sessions", { command: "claude --dangerously-skip-permissions 'exit 7'", cwd: project })).body;
  assert.equal(session.fake, true);
  assert.equal(session.agent, "claude");
  const term = await openTerm(server, session.id);
  assert.deepEqual(await term.waitFor("exit"), { t: "exit", exitCode: 7, signal: null });
  const settled = await ended(session.id);
  assert.deepEqual([settled.status, settled.exitCode, settled.signal], ["exited", 7, null]);
  await term.close();
});

test("a plain shell session: login shell in the chosen folder, with the session's environment", async () => {
  const session: Session = (await server.api("POST", "/sessions", { profileId: "shell", cwd: project })).body;
  assert.equal(session.command, "");
  assert.equal(session.fake, false);
  const term = await openTerm(server, session.id);
  await term.waitFor("snapshot");
  term.type('echo "[$TDZ_SESSION_ID|$TERM|$PWD]"\r');
  await term.waitForOutput(`[${session.id}|xterm-256color|${project}]`);
  term.type("exit 3\r");
  assert.deepEqual(await term.waitFor("exit"), { t: "exit", exitCode: 3, signal: null });
  await term.close();
});

test("a command that is over at once still leaves a settled session with its output", async () => {
  const created = await server.api("POST", "/sessions", { command: "echo quick-$((6*7))", cwd: project });
  assert.equal(created.status, 201);
  const settled = await ended(created.body.id);
  assert.deepEqual([settled.status, settled.exitCode], ["exited", 0]);
  const term = await openTerm(server, settled.id);
  assert.match((await term.waitFor("snapshot")).data, /quick-42/);
  assert.deepEqual(await term.waitFor("exit"), { t: "exit", exitCode: 0, signal: null });
  await term.close();
});

test("a host killed behind the server's back: the session becomes lost and its viewer is told", async () => {
  const session: Session = (await server.api("POST", "/sessions", { profileId: "codex", cwd: project })).body;
  const term = await openTerm(server, session.id);
  await term.waitFor("snapshot");
  process.kill(readState(join(server.dataDir, "sessions", session.id))!.hostPid, "SIGKILL");
  assert.deepEqual(await term.waitFor("exit"), { t: "exit", exitCode: null, signal: null });
  assert.equal((await ended(session.id)).status, "lost");
  assert.equal((await server.api("DELETE", `/sessions/${session.id}`)).status, 204);
  await term.close();
});
