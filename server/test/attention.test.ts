// Session.attention from its sources — hooks, the screen, the person's own typing — and the push
// messages that follow. Against a stand-in for the session manager; the real thing end to end is
// in signals-e2e.test.ts.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { Attention, Session, Settings } from "../../shared/api.ts";
import type { PushPayload } from "../../shared/notices.ts";
import { ApiFailure } from "../src/errors.ts";
import type { HostState } from "../src/sessions/host.ts";
import { openDatabase } from "../src/db/database.ts";
import { cleanMessage, createAttention, isPersonInput } from "../src/signals/attention.ts";
import type { EndReason } from "../src/sessions/manager.ts";
import { createNotifier } from "../src/signals/notifier.ts";
import { createAttentionStore } from "../src/signals/store.ts";
import type { AttentionStore, StoredAttention } from "../src/signals/store.ts";

function session(id: string, more: Partial<Session> = {}): Session {
  return {
    id, name: `claude · ${id}`, named: false, title: null, folder: null, agent: "claude", command: "claude", profileId: null, cwd: "/tmp", status: "running", exitCode: null, signal: null,
    createdAt: "2026-01-01T00:00:00.000Z", exitedAt: null, place: 1, lastOutputAt: null, lastLine: "", cols: 80, rows: 24, viewers: 0, fake: true,
    agentPath: null, agentName: null, attention: null, git: null, project: null, tmux: null, account: "claude", signIn: false, clock: null, switching: null, moved: null, atLimit: { autoSwitch: null, autoContinue: null }, ...more,
  };
}

/** The manager as the attention module sees it, with levers for what hosts and people do. */
function fakeManager() {
  const sessions = new Map<string, Session>();
  const stateListeners = new Set<(session: Session, state: HostState) => void>();
  const endedListeners = new Set<(session: Session, why: EndReason) => void>();
  const isLive = (s: Session) => s.status === "starting" || s.status === "running";
  /** As the real manager: a session TDZ started inside tmux and is merely detached from still has a voice. */
  const hasVoice = (s: Session) => isLive(s) || (s.tmux?.role === "launch" && s.status === "exited" && s.lastLine.startsWith("detached — still running in tmux"));
  return {
    sessions,
    /** Every value setAttention was given that changed something, in order. */
    history: [] as (Attention | null)[],
    add(id: string, more: Partial<Session> = {}) {
      sessions.set(id, session(id, more));
    },
    find: (id: string) => sessions.get(id) ?? null,
    signalSession(id: unknown, token: unknown) {
      const found = typeof id === "string" ? sessions.get(id) : undefined;
      return found && hasVoice(found) && token === `token-${found.id}` ? found : null;
    },
    setAttention(id: string, attention: Attention | null) {
      const found = sessions.get(id);
      if (!found || !hasVoice(found) || JSON.stringify(found.attention) === JSON.stringify(attention)) return;
      sessions.set(id, { ...found, attention });
      this.history.push(attention);
    },
    onHostState(listener: (session: Session, state: HostState) => void) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    onEnded(listener: (session: Session, why: EndReason) => void) {
      endedListeners.add(listener);
      return () => endedListeners.delete(listener);
    },
    /** The host reports what its screen shows. `asking` undefined: a host from before it knew. */
    screen(id: string, asking: boolean | undefined) {
      for (const listener of stateListeners) listener(sessions.get(id)!, { asking } as HostState);
    },
    /** TDZ loses its tmux client on a session it started inside tmux and cannot attach a new one: the "detached" fallback. What the agent said stands. */
    detach(id: string) {
      const detached = { ...sessions.get(id)!, status: "exited" as const, tmux: { name: `tdz-${id}`, role: "launch" as const }, lastLine: `detached — still running in tmux as tdz-${id} (its tmux client keeps ending)` };
      sessions.set(id, detached);
      for (const listener of endedListeners) listener(detached, "detached");
    },
    /** …and gets a client on it again. */
    reattach(id: string) {
      sessions.set(id, { ...sessions.get(id)!, status: "running", lastLine: "" });
    },
    end(id: string, more: Partial<Session> = {}, why: EndReason = "ended") {
      const ended = { ...sessions.get(id)!, status: "exited" as const, exitCode: 0, attention: null, ...more };
      sessions.set(id, ended);
      for (const listener of endedListeners) listener(ended, why);
    },
  };
}

/** A store that lives as long as the test: what a database is to a server that restarts. */
function memoryStore(): AttentionStore & { rows: Map<string, StoredAttention> } {
  const rows = new Map<string, StoredAttention>();
  return { rows, all: () => [...rows.values()], save: (stored) => void rows.set(stored.sessionId, stored), remove: (id) => void rows.delete(id) };
}

function setup(t: TestContext, store?: AttentionStore, manager = fakeManager()) {
  if (!manager.sessions.has("a")) manager.add("a");
  let clock = Date.parse("2026-03-01T10:00:00.000Z");
  const attention = createAttention({ manager, store, now: () => new Date((clock += 1000)) });
  t.after(() => attention.close());
  const raised: string[] = [];
  attention.onRaised((id, kind) => raised.push(`${id} ${kind}`));
  const signal = (kind: string, message?: string, id = "a") => attention.signal({ sessionId: id, token: `token-${id}`, kind, message });
  const type = (text = "y", id = "a") => attention.input(id, Buffer.from(text));
  const now = (id = "a") => manager.find(id)!.attention;
  return { manager, attention, raised, signal, type, now };
}

test("a hook raises attention; input from the person clears it", (t) => {
  const { raised, signal, type, now } = setup(t);
  signal("needs-input", "Claude needs your permission to use Bash");
  assert.deepEqual(now(), { kind: "needs-input", source: "hook", at: "2026-03-01T10:00:01.000Z", message: "Claude needs your permission to use Bash" });
  type("1");
  assert.equal(now(), null);
  signal("turn-done");
  assert.deepEqual(now(), { kind: "turn-done", source: "hook", at: "2026-03-01T10:00:02.000Z", message: "" });
  type("next prompt\r");
  assert.equal(now(), null);
  assert.deepEqual(raised, ["a needs-input", "a turn-done"]);
});

test("POST /api/signal's body is checked: kind, message, and above all the token", (t) => {
  const { attention, manager, now } = setup(t);
  manager.add("gone", { status: "exited" });
  const refused = (body: unknown, status: number) => assert.throws(() => attention.signal(body), (err: unknown) => err instanceof ApiFailure && err.status === status, JSON.stringify(body));
  refused(null, 400);
  refused([], 400);
  refused({ sessionId: "a", token: "token-a", kind: "shout" }, 400);
  refused({ sessionId: "a", token: "token-a" }, 400);
  refused({ sessionId: "a", token: "token-a", kind: "needs-input", message: 7 }, 400);
  refused({ sessionId: "a", token: "token-b", kind: "needs-input" }, 403);
  refused({ sessionId: "a", kind: "needs-input" }, 403);
  refused({ sessionId: "nobody", token: "token-nobody", kind: "needs-input" }, 403);
  refused({ sessionId: "gone", token: "token-gone", kind: "needs-input" }, 403); // it has ended
  refused({ sessionId: ["a"], token: "token-a", kind: "needs-input" }, 403);
  assert.equal(now(), null);
  assert.deepEqual(manager.history, []);
});

test("needs-input outranks turn-done; clear clears either", (t) => {
  const { signal, now, raised } = setup(t);
  signal("turn-done", "All done.");
  signal("needs-input", "waiting for review");
  assert.equal(now()?.kind, "needs-input");
  signal("turn-done", "ignored");
  assert.deepEqual([now()?.kind, now()?.message], ["needs-input", "waiting for review"], "a finished turn does not hide a pending question");
  signal("clear");
  assert.equal(now(), null);
  signal("turn-done");
  signal("clear", "whatever");
  assert.equal(now(), null);
  assert.deepEqual(raised, ["a turn-done", "a needs-input", "a turn-done"]);
});

test("`at` is when this attention began: a confirmation keeps it, a different message is a new event", (t) => {
  const { signal, now, raised } = setup(t);
  signal("turn-done", "First answer.");
  const first = now()!.at;
  signal("turn-done"); // claude's idle reminder a minute later
  signal("turn-done", "First answer.");
  assert.deepEqual(now(), { kind: "turn-done", source: "hook", at: first, message: "First answer." });
  signal("turn-done", "Second answer."); // a new turn ended (the prompt was typed where TDZ did not see it)
  assert.notEqual(now()!.at, first);
  assert.equal(now()!.message, "Second answer.");
  assert.deepEqual(raised, ["a turn-done", "a turn-done"]);
});

test("the screen raises needs-input and clears it again", (t) => {
  const { manager, now, raised, signal } = setup(t);
  manager.screen("a", false);
  assert.equal(now(), null);
  manager.screen("a", true);
  assert.deepEqual(now(), { kind: "needs-input", source: "screen", at: "2026-03-01T10:00:01.000Z", message: "" });
  manager.screen("a", true); // the same again: nothing new
  manager.screen("a", undefined); // a host that has not looked at its screen yet (a new tmux client taking over): no news
  assert.equal(now()?.kind, "needs-input");
  manager.screen("a", false);
  assert.equal(now(), null);
  // It replaces turn-done, and a later turn-done does not replace it.
  signal("turn-done");
  manager.screen("a", true);
  signal("turn-done");
  assert.equal(now()?.kind, "needs-input");
  assert.deepEqual(raised, ["a needs-input", "a turn-done", "a needs-input"]);
  assert.equal(manager.history.length, 4);
});

test("the server waits for the input box: what is there instead needs the person, whatever the host makes of it, until the box is there", (t) => {
  const { manager, attention, now, raised, type } = setup(t);
  attention.question("a", "asks", "Needs you");
  assert.deepEqual([now()?.kind, now()?.source, now()?.message], ["needs-input", "screen", "Needs you"]);
  manager.screen("a", false); // (an older host does not know the question)
  type("1");
  attention.question("a", "asks", "Needs you");
  assert.equal(now()?.kind, "needs-input");
  attention.question("a", "over");
  assert.equal(now(), null);
  assert.deepEqual(raised, ["a needs-input"], "told once");
  // nobody waits any more: it ends as any other does
  attention.question("a", "asks");
  attention.question("a", "left");
  assert.equal(now()?.kind, "needs-input");
  type("1");
  assert.equal(now(), null);
  // what the host sees as well is over when the host says so
  attention.question("a", "asks");
  manager.screen("a", true);
  attention.question("a", "over");
  assert.equal(now()?.kind, "needs-input");
  manager.screen("a", false);
  assert.equal(now(), null);
  attention.question("nobody", "asks");
});

test("hook and screen seeing the same question: one attention, the hook's message, the first `at`", (t) => {
  // the usual order: the hook fires, the host sees the dialog within a second
  const first = setup(t);
  first.signal("needs-input", "Claude needs your permission to use Bash");
  const at = first.now()!.at;
  first.manager.screen("a", true);
  assert.deepEqual(first.now(), { kind: "needs-input", source: "hook", at, message: "Claude needs your permission to use Bash" });
  assert.deepEqual(first.raised, ["a needs-input"]);
  // answered somewhere TDZ does not see (another tmux client): the screen says it is over
  first.manager.screen("a", false);
  assert.equal(first.now(), null);

  // the other order
  const second = setup(t);
  second.manager.screen("a", true);
  const seenAt = second.now()!.at;
  second.signal("needs-input", "Claude needs your permission to use Edit");
  assert.deepEqual(second.now(), { kind: "needs-input", source: "hook", at: seenAt, message: "Claude needs your permission to use Edit" });
  assert.deepEqual(second.raised, ["a needs-input"]);
  second.manager.screen("a", false);
  assert.equal(second.now(), null);
});

test("answered and finished before the host has looked again: the finished turn is not lost", (t) => {
  const { manager, signal, type, now, raised } = setup(t);
  signal("needs-input", "Claude needs your permission to use Bash");
  manager.screen("a", true);
  type("3"); // "no": the dialog closes and the agent ends its turn at once
  signal("turn-done", "Understood, I won't do that.");
  assert.equal(now()?.kind, "needs-input", "the question still stands: the host has not looked again");
  manager.screen("a", false);
  assert.deepEqual(now(), { kind: "turn-done", source: "hook", at: "2026-03-01T10:00:02.000Z", message: "Understood, I won't do that." });
  assert.deepEqual(raised, ["a needs-input", "a turn-done"]);
  // the same for a question only the screen reported (codex, opencode)
  type("next\r");
  manager.screen("a", true);
  signal("turn-done");
  manager.screen("a", false);
  assert.deepEqual([now()?.kind, now()?.source], ["turn-done", "hook"]);
  // a new question, a clear or the person's typing in between makes the held "done" history
  type("x");
  manager.screen("a", true);
  signal("turn-done");
  signal("clear");
  manager.screen("a", false);
  assert.equal(now(), null);
});

test("a needs-input signalled by hand, which the screen never showed, stays until the person types", (t) => {
  const { manager, signal, type, now } = setup(t);
  signal("needs-input", "waiting for review");
  manager.screen("a", false);
  signal("turn-done"); // the agent's turn ends right after it asked
  assert.deepEqual([now()?.kind, now()?.message], ["needs-input", "waiting for review"]);
  type("ok go\r");
  assert.equal(now(), null);
});

test("typing does not clear a question that is on the screen — the screen says when it is over", (t) => {
  const { manager, signal, type, now, raised } = setup(t);
  signal("needs-input", "Claude needs your permission to use Bash");
  manager.screen("a", true);
  const asked = now();
  const changes = manager.history.length;
  type("\x1b[B"); // arrow down in the dialog: moves the selection, answers nothing
  type("\x1b[A");
  assert.deepEqual(now(), asked);
  assert.equal(manager.history.length, changes, "no null in between, so nobody is told twice");
  type("1"); // the answer; the host has not looked again yet
  assert.deepEqual(now(), asked);
  manager.screen("a", false);
  assert.equal(now(), null, "gone with the dialog");

  // a question only the screen reported behaves the same
  manager.screen("a", true);
  type("x");
  assert.equal(now()?.source, "screen");
  manager.screen("a", false);
  assert.equal(now(), null);

  // a hook's question the screen has not shown (yet): the key clears it; if the dialog is still up, the screen raises it again
  signal("needs-input", "Claude needs your permission to use Edit");
  type("\x1b[B");
  assert.equal(now(), null);
  manager.screen("a", true);
  assert.deepEqual([now()?.kind, now()?.source], ["needs-input", "screen"]);
  assert.deepEqual(raised, ["a needs-input", "a needs-input", "a needs-input", "a needs-input"]);
});

test("what a terminal sends by itself is not the person typing", (t) => {
  const { signal, type, now } = setup(t);
  assert.equal(isPersonInput(Buffer.from("\x1b[I")), false, "focus in");
  assert.equal(isPersonInput(Buffer.from("\x1b[O\x1b[I")), false, "focus out and in");
  assert.equal(isPersonInput(Buffer.from("\x1b[<64;10;5M\x1b[<0;3;4m")), false, "mouse wheel and release");
  assert.equal(isPersonInput(Buffer.from("\x1b[M !!")), false, "old-style mouse report");
  const answers = ["\x1b[?1;2c", "\x1b[>0;276;0c", "\x1b[24;1R", "\x1b[?24;1R", "\x1b[0n", "\x1b[?997;1n", "\x1b[?2026;2$y", "\x1b[?0u", "\x1b[8;30;90t", "\x1b]11;rgb:0a0a/0b0b/0c0c\x1b\\", "\x1b]10;rgb:ff/ff/ff\x07", "\x1bP>|xterm.js(5.6.0)\x1b\\", "\x1b_Gi=31;OK\x1b\\"];
  for (const answer of answers) assert.equal(isPersonInput(Buffer.from(answer)), false, `an answer to the program: ${JSON.stringify(answer)}`);
  assert.equal(isPersonInput(Buffer.from(answers.join("") + "y")), true);
  for (const key of ["\x1b", "\x1b[A", "\x1b[1;5C", "\x1b[200~hello\x1b[201~", "\x1b[13;2u", "\x1bOP", "\x1b[15~"]) assert.equal(isPersonInput(Buffer.from(key)), true, `a key: ${JSON.stringify(key)}`);
  assert.equal(isPersonInput(Buffer.from("")), false);
  assert.equal(isPersonInput(Buffer.from("\x1b[I1")), true);
  assert.equal(isPersonInput(Buffer.from("\r")), true);
  assert.equal(isPersonInput(Buffer.from("\x1b[A")), true, "arrow keys are typing");
  assert.equal(isPersonInput(Buffer.from("é")), true);
  signal("turn-done");
  type("\x1b[I");
  assert.equal(now()?.kind, "turn-done", "looking at the session is not answering it");
  type("\x1b[I\r");
  assert.equal(now(), null);
});

test("a session signalling faster than ten times a second: the extra ones are folded into the latest", async (t) => {
  const { manager, signal, now } = setup(t);
  manager.add("b");
  for (let i = 1; i <= 500; i++) signal("turn-done", `turn ${i}`);
  signal("turn-done", "from another session", "b");
  // ten went through at once (each a new message, so a new event); the rest wait as one
  assert.equal(manager.history.filter((a) => a?.message.startsWith("turn ")).length, 10);
  assert.equal(now()?.message, "turn 10");
  assert.equal(now("b")?.message, "from another session", "another session is not held up");
  await delay(1200);
  assert.equal(now()?.message, "turn 500", "the latest, once the second is over");
  assert.equal(manager.history.filter((a) => a?.message.startsWith("turn ")).length, 11);
  signal("clear");
  assert.equal(now(), null, "and the next second starts afresh");
});

test("messages are made one safe line of at most 200 characters", (t) => {
  assert.equal(cleanMessage("  All done.\n\nNext:\tthe\x1b[31m tests\u0007 \u202e"), "All done. Next: the [31m tests");
  assert.equal(cleanMessage(undefined), "");
  assert.equal(cleanMessage(42), "");
  const long = cleanMessage("é".repeat(500));
  assert.equal(Array.from(long).length, 200);
  assert.ok(long.endsWith("…"));
  assert.equal(Array.from(cleanMessage("😀".repeat(300))).length, 200, "counted in characters, not half ones");
  const { signal, now } = setup(t);
  signal("needs-input", "line one\r\nline two\u0000");
  assert.equal(now()?.message, "line one line two");
});

test("sessions are independent, and an ended one takes no more signals", (t) => {
  const { manager, signal, type, now } = setup(t);
  manager.add("b");
  signal("needs-input", "for a");
  signal("turn-done", "for b", "b");
  type("x", "b");
  assert.equal(now("a")?.message, "for a");
  assert.equal(now("b"), null);
  manager.end("a");
  assert.equal(now("a"), null);
  assert.throws(() => signal("needs-input"), (err: unknown) => err instanceof ApiFailure && err.status === 403);
});

test("a session TDZ is only detached from keeps what its agent said, and goes on signalling; with nobody reading its screen, the hooks have the only word", (t) => {
  const store = memoryStore();
  const { manager, signal, now, raised } = setup(t, store);
  for (const id of ["b", "c"]) manager.add(id);
  signal("turn-done", "Done with the tests.");
  signal("needs-input", "Claude needs your permission to use Bash", "b");
  manager.screen("b", true); // the dialog is on b's screen
  const stood = { a: now("a"), b: now("b") };
  for (const id of ["a", "b", "c"]) manager.detach(id);
  assert.deepEqual([now("a"), now("b"), now("c")], [stood.a, stood.b, null], "YOUR TURN and NEEDS YOU are not dropped");
  assert.deepEqual([...store.rows.keys()].sort(), ["a", "b"], "and stay stored");

  // a question asked in the pane afterwards is heard
  signal("needs-input", "Claude needs your permission to use Edit", "c");
  assert.deepEqual([now("c")?.kind, now("c")?.message], ["needs-input", "Claude needs your permission to use Edit"]);
  // b's dialog was answered in tmux itself and the agent finished its turn: no host will report the dialog gone, so the hook's word counts
  signal("turn-done", "Ran the command.", "b");
  assert.deepEqual([now("b")?.kind, now("b")?.message], ["turn-done", "Ran the command."]);
  // …while a question made by hand stays across the agent's own "turn done", as everywhere
  signal("needs-input", "waiting for review");
  signal("turn-done", "ignored");
  assert.equal(now("a")?.message, "waiting for review");
  assert.deepEqual(raised, ["a turn-done", "b needs-input", "c needs-input", "b turn-done", "a needs-input"]);

  // attached again: the screen is read anew — c's dialog is still up, and ends when it leaves the screen
  manager.reattach("c");
  manager.screen("c", true);
  assert.equal(now("c")?.kind, "needs-input");
  manager.screen("c", false);
  assert.equal(now("c"), null);
  // ended for good (its tmux session is gone): forgotten like any ended session
  manager.end("b");
  assert.equal(now("b"), null);
  assert.deepEqual([...store.rows.keys()], ["a"]);
});

// ---- across a server restart -----------------------------------------------------------------------

/** The same sessions as a new server finds them: still running, attention not yet known. */
function restarted(before: ReturnType<typeof fakeManager>) {
  const manager = fakeManager();
  for (const [id, session] of before.sessions) manager.sessions.set(id, { ...session, attention: null });
  return manager;
}

test("what stands is put back after a restart, with its `at` — and nobody is told again", (t) => {
  const store = memoryStore();
  const first = setup(t, store);
  for (const id of ["b", "c", "d"]) first.manager.add(id);
  first.signal("needs-input", "waiting for review"); // by hand: the screen never showed it
  first.signal("turn-done", "All done.", "b");
  first.signal("needs-input", "Claude needs your permission to use Bash", "c");
  first.manager.screen("c", true); // a dialog, seen
  first.manager.screen("d", true); // a question only the screen reported
  const stood = Object.fromEntries(["a", "b", "c", "d"].map((id) => [id, first.now(id)]));
  first.attention.close();
  assert.equal(store.rows.size, 4, "closing the server forgets nothing");

  const second = setup(t, store, restarted(first.manager));
  for (const id of ["a", "b", "c", "d"]) assert.deepEqual(second.now(id), stood[id], id);
  assert.deepEqual(second.raised, []);
  // The hosts report what is on the screens now: c's dialog is still up, d's was answered meanwhile.
  second.manager.screen("a", false);
  second.manager.screen("b", false);
  second.manager.screen("c", true);
  second.manager.screen("d", false);
  assert.deepEqual(second.now("a"), stood.a, "the hand-made signal is still waiting");
  assert.deepEqual(second.now("b"), stood.b);
  assert.deepEqual(second.now("c"), stood.c, "the same question, since the same moment");
  assert.equal(second.now("d"), null, "answered while the server was away");
  assert.deepEqual(second.raised, []);
  // and c's dialog ends like any other that was seen
  second.manager.screen("c", false);
  assert.equal(second.now("c"), null);
  assert.deepEqual([...store.rows.keys()].sort(), ["a", "b"]);
});

test("the store follows every change, and lets go of sessions that ended or are gone", (t) => {
  const store = memoryStore();
  const { manager, signal, type, now } = setup(t, store);
  signal("turn-done", "Done.");
  assert.deepEqual(store.rows.get("a"), { sessionId: "a", attention: now()!, seen: false });
  signal("needs-input", "a question");
  manager.screen("a", true);
  assert.deepEqual(store.rows.get("a"), { sessionId: "a", attention: now()!, seen: true });
  signal("clear");
  assert.equal(store.rows.size, 0);
  manager.screen("a", false);
  signal("turn-done");
  type("x");
  assert.equal(store.rows.size, 0);
  signal("needs-input", "again");
  manager.end("a");
  assert.equal(store.rows.size, 0, "an ended session's row goes");

  // rows of sessions that ended or were deleted while the server was away are dropped when it starts
  const at = "2026-03-01T09:00:00.000Z";
  store.save({ sessionId: "ended", attention: { kind: "turn-done", source: "hook", at, message: "" }, seen: false });
  store.save({ sessionId: "deleted", attention: { kind: "needs-input", source: "hook", at, message: "" }, seen: false });
  const next = fakeManager();
  next.add("ended", { status: "exited" });
  setup(t, store, next);
  assert.equal(store.rows.size, 0);
});

test("the database store: rows go with their session; what it cannot read is as if it were not there", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const session = db.prepare("INSERT INTO sessions (id, name, agent, command, original_command, cwd, status, created_at, cols, rows, socket_path) VALUES (?, 'n', 'claude', 'claude', 'claude', '/tmp', 'running', '2026-01-01', 80, 24, '/tmp/s')");
  for (const id of ["a", "b", "c"]) session.run(id);
  const store = createAttentionStore(db);
  const at = "2026-03-01T09:00:00.000Z";
  store.save({ sessionId: "a", attention: { kind: "needs-input", source: "screen", at, message: "" }, seen: true });
  store.save({ sessionId: "a", attention: { kind: "needs-input", source: "hook", at, message: "Claude needs your permission to use Bash" }, seen: true });
  store.save({ sessionId: "b", attention: { kind: "turn-done", source: "hook", at, message: "Done." }, seen: false });
  assert.deepEqual(store.all(), [
    { sessionId: "a", attention: { kind: "needs-input", source: "hook", at, message: "Claude needs your permission to use Bash" }, seen: true },
    { sessionId: "b", attention: { kind: "turn-done", source: "hook", at, message: "Done." }, seen: false },
  ]);
  db.prepare("INSERT INTO session_attention (session_id, kind, source, at, message, seen) VALUES ('c', 'shouting', 'hook', ?, '', 0)").run(at);
  assert.deepEqual(store.all().map((row) => row.sessionId), ["a", "b"]);
  store.remove("b");
  db.prepare("DELETE FROM sessions WHERE id = 'a'").run();
  assert.deepEqual(store.all(), []);
  assert.throws(() => store.save({ sessionId: "nobody", attention: { kind: "turn-done", source: "hook", at, message: "" }, seen: false }), "no row without its session");
});

// ---- push messages -------------------------------------------------------------------------------

// Long enough that a busy machine (the test files run side by side) cannot blur "before" and "after".
const SETTLE_MS = 100;

function notifying(t: TestContext, notify: Partial<Settings["notify"]> = {}, minGapMs = 10_000) {
  const base = setup(t);
  const sent: { payload: PushPayload; urgency: string; topic: string | undefined }[] = [];
  const settings = { notify: { needsInput: true, turnDone: true, exited: true, ...notify } };
  const notifier = createNotifier({
    attention: base.attention,
    manager: base.manager,
    settings: { get: () => ({ theme: "original", fakeAgents: true, tmux: false, hooks: { claude: true, codex: true, opencode: true }, notify: settings.notify, usage: { claude: "auto", codex: "auto" }, autoContinue: false, autoSwitch: false }) },
    push: { send: (payload, options) => void sent.push({ payload, urgency: options.urgency, topic: options.topic }) },
    settleMs: SETTLE_MS,
    minGapMs,
  });
  t.after(() => notifier.close());
  return { ...base, sent, settings };
}

test("attention that stands is pushed, with the session's name and the hook's message", async (t) => {
  const { signal, sent } = notifying(t);
  signal("needs-input", "Claude needs your permission to use Bash");
  assert.equal(sent.length, 0, "not at once");
  await delay(SETTLE_MS * 2);
  assert.deepEqual(sent, [{
    payload: { title: "claude · a needs you", body: "Claude needs your permission to use Bash", tag: "tdz-a", url: "/sessions/a", sessionId: "a" },
    urgency: "high",
    topic: "a",
  }]);
});

test("a question answered right away is not pushed; the screen's question gets the hook's message", async (t) => {
  const { signal, type, manager, sent } = notifying(t);
  signal("needs-input", "quick one");
  type("1");
  await delay(SETTLE_MS * 2);
  assert.equal(sent.length, 0);
  manager.screen("a", true);
  signal("needs-input", "Claude needs your permission to use Edit");
  await delay(SETTLE_MS * 2);
  assert.deepEqual(sent.map((s) => s.payload.body), ["Claude needs your permission to use Edit"]);
});

test("turn-done then needs-input within the wait: one message, for the question", async (t) => {
  const { signal, sent } = notifying(t);
  signal("turn-done", "Done.");
  signal("needs-input");
  await delay(SETTLE_MS * 2);
  assert.deepEqual(sent.map((s) => [s.payload.title, s.payload.body, s.urgency]), [["claude · a needs you", "It is asking something.", "high"]]);
});

test("Settings.notify chooses the events", async (t) => {
  const { signal, type, manager, sent, settings } = notifying(t, { needsInput: false, turnDone: false, exited: false });
  signal("needs-input");
  await delay(SETTLE_MS * 2);
  type();
  signal("turn-done");
  await delay(SETTLE_MS * 2);
  manager.add("b");
  manager.end("b");
  assert.equal(sent.length, 0);
  settings.notify = { needsInput: false, turnDone: true, exited: true };
  type();
  signal("turn-done", "Finished the refactor.");
  await delay(SETTLE_MS * 2);
  manager.end("a", { exitCode: 3 });
  assert.deepEqual(sent.map((s) => [s.payload.title, s.payload.body, s.urgency]), [
    ["claude · a — your turn", "Finished the refactor.", "normal"],
    ["claude · a ended", "Failed — EXIT 3", "normal"],
  ]);
});

test("at most one message per session and kind within the gap — the rest is deferred, not dropped", async (t) => {
  const GAP_MS = 1000;
  const { signal, type, sent, manager } = notifying(t, {}, GAP_MS);
  manager.add("b");
  signal("needs-input", "question 0");
  signal("needs-input", "other session", "b");
  await delay(SETTLE_MS * 2);
  assert.deepEqual(sent.map((s) => s.payload.body), ["question 0", "other session"]);
  // answered, and asked again twice within the gap
  type();
  signal("needs-input", "question 1");
  await delay(SETTLE_MS * 2);
  type();
  signal("needs-input", "question 2");
  await delay(SETTLE_MS * 2);
  assert.equal(sent.length, 2, "not yet: the gap has not passed");
  await delay(GAP_MS);
  assert.deepEqual(sent.map((s) => s.payload.body), ["question 0", "other session", "question 2"], "the one that stands when the gap has passed");
  // one that was answered before the gap passed is never told
  type();
  signal("needs-input", "question 3");
  type();
  await delay(GAP_MS + SETTLE_MS * 2);
  assert.equal(sent.length, 3);
});

test("an agent that keeps changing its message is still told: the first wait is not started over", async (t) => {
  const { signal, sent } = notifying(t);
  const started = Date.now();
  const flapping = setInterval(() => signal("needs-input", `attempt ${Date.now() - started}`), SETTLE_MS / 4);
  t.after(() => clearInterval(flapping));
  await delay(SETTLE_MS * 3);
  clearInterval(flapping);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.payload.body, /^attempt \d+$/);
});

test("what a detached session's agent says is still pushed — also what it said just before TDZ lost its client; its real end is news", async (t) => {
  const { manager, signal, sent } = notifying(t);
  signal("needs-input", "Claude needs your permission to use Bash");
  manager.detach("a"); // within the wait
  await delay(SETTLE_MS * 2);
  assert.deepEqual(sent.map((s) => s.payload.body), ["Claude needs your permission to use Bash"], "the question is told, the detaching is not");
  signal("clear");
  signal("turn-done", "All done.");
  await delay(SETTLE_MS * 2);
  assert.deepEqual(sent.map((s) => s.payload.body), ["Claude needs your permission to use Bash", "All done."]);
  manager.end("a", { exitCode: 0 });
  assert.deepEqual(sent.at(-1)?.payload.body, "Finished.");
});

test("how a session ended — and no message for an end that is not news", (t) => {
  const { manager, sent } = notifying(t);
  const end = (id: string, more: Partial<Session>, why?: EndReason) => {
    manager.add(id);
    manager.end(id, more, why);
  };
  end("b", { exitCode: 0 });
  end("c", { exitCode: 3 });
  end("d", { exitCode: null, signal: "SIGKILL" }); // killed by something else (the system ran out of memory, say)
  end("e", { status: "lost", exitCode: null });
  end("f", { exitCode: null, signal: "SIGHUP" }, "stopped"); // the person pressed STOP
  end("g", { exitCode: null, signal: "SIGKILL" }, "stopped"); // … or KILL
  end("h", { exitCode: null }, "detached"); // a tmux client let go; what ran in tmux runs on
  assert.deepEqual(sent.map((s) => [s.payload.sessionId, s.payload.body]), [["b", "Finished."], ["c", "Failed — EXIT 3"], ["d", "Killed."], ["e", "Lost — its host vanished."]]);
});
