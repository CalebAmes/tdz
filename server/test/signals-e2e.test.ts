// "The agent needs you", end to end: real session hosts, the stand-in agents with their real
// dialogs, the hooks TDZ passes them at launch, bin/tdz-signal posting back to this server.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Attention, Session } from "../../shared/api.ts";
import { openEvents, openTerm, startTestServer, tempDir, until } from "./helpers.ts";
import type { TermClient, TestServer } from "./helpers.ts";

const dataDir = tempDir();
let port: number;
let server: TestServer;
let work: string;

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => probe.once("listening", resolve));
  const found = (probe.address() as AddressInfo).port;
  await new Promise((resolve) => probe.close(resolve));
  return found;
}

/**
 * The stand-ins at three times their normal speed rather than with no delays at all: as with the
 * real tools, there is then a moment between a prompt being sent (claude's "clear" hook) and the
 * permission dialog it leads to (the "needs-input" hook), so the two arrive in order.
 */
const start = () =>
  startTestServer({
    dataDir,
    config: { TDZ_PORT: String(port) }, // fixed, so sessions started before a restart still find the server
    env: { ...process.env, SHELL: "/bin/sh", FAKE_AGENT_SPEED: "3", FAKE_AGENT_HOME: join(dataDir, "fake-agent") },
  });

before(async () => {
  port = await freePort();
  server = await start();
  work = join(server.home, "work");
  mkdirSync(work, { recursive: true });
});
after(() => server.destroy());

const attentionOf = async (id: string): Promise<Attention | null> => (await server.api("GET", `/sessions/${id}`)).body.attention;
const attentionIs = (id: string, check: (attention: Attention | null) => boolean, what: string) => until(async () => check(await attentionOf(id)), what, 30_000);

async function launch(command: string): Promise<{ session: Session; term: TermClient }> {
  const res = await server.api("POST", "/sessions", { command, cwd: work, cols: 100, rows: 30 });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const term = await openTerm(server, res.body.id);
  await term.waitFor("snapshot");
  return { session: res.body, term };
}

/** Types a prompt once the agent's input box is up. "danger" makes the stand-ins ask for permission. */
async function prompt(term: TermClient, ready: RegExp | string, text: string) {
  const first = term.messages.find((m) => m.t === "snapshot") as { data: string };
  await until(() => (typeof ready === "string" ? (first.data + term.output()).includes(ready) : ready.test(first.data + term.output())), `the agent to be ready (${ready})`, 20_000);
  term.type(text + "\r");
}

test("claude: its hooks say needs-input with the tool's name, then turn-done; typing clears each", async () => {
  const { session, term } = await launch("claude");
  await prompt(term, "for shortcuts", "hello danger");
  await attentionIs(session.id, (a) => a?.kind === "needs-input" && a.source === "hook", "needs-input from claude's Notification hook");
  const asked = (await attentionOf(session.id))!;
  assert.match(asked.message, /^Claude needs your permission to use (Bash|Edit)$/);
  // The host sees the same dialog within its next look; that changes nothing about the attention.
  await delay(2000);
  assert.deepEqual(await attentionOf(session.id), asked);

  term.type("1"); // "Yes"
  // The question is over when its dialog has left the screen — by then the turn may already have ended, too.
  await attentionIs(session.id, (a) => a?.kind !== "needs-input", "the question to be over");
  await attentionIs(session.id, (a) => a?.kind === "turn-done", "turn-done from claude's Stop hook");
  assert.deepEqual({ ...(await attentionOf(session.id))!, at: "" }, { kind: "turn-done", source: "hook", at: "", message: "" });

  // The next prompt clears it — through the keys, and claude's UserPromptSubmit hook says so too.
  term.type("thanks\r");
  await attentionIs(session.id, (a) => a === null || a.kind === "needs-input", "cleared by the next prompt");
  await term.close();
});

test("claude with its hooks switched off: the screen alone says needs-input, and nothing says turn-done", async () => {
  await server.api("PATCH", "/settings", { hooks: { claude: false } });
  const { session, term } = await launch("claude");
  await server.api("PATCH", "/settings", { hooks: { claude: true } });
  await prompt(term, "for shortcuts", "hello danger");
  await attentionIs(session.id, (a) => a?.kind === "needs-input", "needs-input read off the screen");
  assert.deepEqual({ ...(await attentionOf(session.id))!, at: "" }, { kind: "needs-input", source: "screen", at: "", message: "" });
  // A key that does not answer (it moves the selection) changes nothing: no gap in which the question seems gone.
  const before = (await attentionOf(session.id))!;
  const events = await openEvents(server);
  term.type("\x1b[B");
  await delay(1500);
  assert.deepEqual(await attentionOf(session.id), before);
  assert.ok(events.lists.every((list) => list.find((s) => s.id === session.id)?.attention !== null), "never null on the events socket");
  await events.close();
  term.type("\r"); // confirm whatever is selected
  await attentionIs(session.id, (a) => a === null, "cleared once the dialog is gone");
  await term.waitForOutput("tokens"); // the turn is over
  await delay(1500);
  assert.equal(await attentionOf(session.id), null, "without hooks nobody reports the end of the turn");
  await term.close();
});

test("codex: the screen says needs-input, its notify hook says turn-done with what it last said", async () => {
  const { session, term } = await launch("codex");
  await prompt(term, "›", "hello danger");
  await attentionIs(session.id, (a) => a?.kind === "needs-input", "needs-input read off the screen");
  assert.equal((await attentionOf(session.id))!.source, "screen");
  term.type("y");
  await attentionIs(session.id, (a) => a?.kind === "turn-done", "turn-done from codex's notify");
  const done = (await attentionOf(session.id))!;
  assert.equal(done.source, "hook");
  assert.ok(done.message.length > 20 && done.message.length <= 200, done.message);
  assert.ok(!/[\n\x1b]/.test(done.message));
  await term.close();
});

test("opencode has no hooks: the screen says needs-input while its permission panel is up", async () => {
  const { session, term } = await launch("opencode");
  await prompt(term, "Ask anything", "hello danger");
  await attentionIs(session.id, (a) => a?.kind === "needs-input" && a.source === "screen", "needs-input read off the screen");
  term.type("y");
  await attentionIs(session.id, (a) => a === null, "cleared by the answer");
  await term.close();
});

test("any program in a session can signal by hand with $TDZ_SIGNAL", async () => {
  const { session, term } = await launch('$TDZ_SIGNAL needs-input "waiting for review"; sleep 60');
  await attentionIs(session.id, (a) => a?.message === "waiting for review", "the hand-made signal");
  assert.deepEqual({ ...(await attentionOf(session.id))!, at: "" }, { kind: "needs-input", source: "hook", at: "", message: "waiting for review" });
  term.type("ok\r");
  await attentionIs(session.id, (a) => a === null, "cleared by typing");
  await term.close();
});

test("a server restart forgets nothing: the question, a hand-made signal, a finished turn — and old sessions' hooks still reach the server", async () => {
  const { session, term } = await launch("claude");
  await prompt(term, "for shortcuts", "hello danger");
  await attentionIs(session.id, (a) => a?.kind === "needs-input" && a.source === "hook", "the question");
  await delay(1500); // the host has seen the dialog too
  const script = await launch('$TDZ_SIGNAL needs-input "waiting for review"; sleep 60');
  const finished = await launch('$TDZ_SIGNAL turn-done "All green."; sleep 60');
  await attentionIs(script.session.id, (a) => a !== null, "the hand-made signal");
  await attentionIs(finished.session.id, (a) => a !== null, "the finished turn");
  const ids = [session.id, script.session.id, finished.session.id];
  const before = await Promise.all(ids.map(attentionOf));
  assert.deepEqual(before.map((a) => [a?.kind, a?.message]), [["needs-input", before[0]!.message], ["needs-input", "waiting for review"], ["turn-done", "All green."]]);
  for (const client of [term, script.term, finished.term]) await client.close();

  await server.close(); // the sessions live on in their hosts
  server = await start();
  assert.equal((await server.api("GET", `/sessions/${session.id}`)).body.status, "running");
  assert.deepEqual(await Promise.all(ids.map(attentionOf)), before, "the same attention, since the same moment");
  await delay(1500);
  assert.deepEqual(await Promise.all(ids.map(attentionOf)), before, "and it stays once the hosts have reported");
  const again = await openTerm(server, session.id);
  await again.waitFor("snapshot");
  again.type("1");
  await attentionIs(session.id, (a) => a?.kind === "turn-done" && a.source === "hook", "the Stop hook of a session started before the restart");
  await again.close();
});
