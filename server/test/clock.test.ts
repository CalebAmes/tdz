// The clock: what it sends and when, and above all when it must not. Against a stand-in for the manager whose
// sessions are a few lines of Claude Code: an input box that takes a paste and an Enter, a menu that would
// take the Enter too. Time is set by hand. The real thing, with the stand-in agent, is in clock-e2e.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { AccountSwitch, Attention, Session, SessionClock, Usage, UsageReading } from "../../shared/api.ts";
import * as screens from "../../shared/asking.fixtures.ts";
import { blockingLimit, namedLimit, nextReset } from "../../shared/limits.ts";
import type { Look } from "../../host/src/client.ts";
import { createClock } from "../src/clock/index.ts";
import { createMessenger } from "../src/clock/messenger.ts";
import { createLimitWatch } from "../src/clock/notice.ts";
import type { LimitStop } from "../src/clock/notice.ts";
import { holds, readPrompt } from "../src/clock/prompt.ts";
import type { Prompt } from "../src/clock/prompt.ts";
import type { ClockStore, Kept } from "../src/clock/store.ts";
import type { PaneRef } from "../src/tmux/index.ts";
import { openDatabase } from "../src/db/database.ts";
import { createSettingsStore, defaultSettings } from "../src/db/settings.ts";
import { ApiFailure } from "../src/errors.ts";
import type { HostLink, HostState } from "../src/sessions/host.ts";
import type { EndReason, SessionReach } from "../src/sessions/manager.ts";
import type { SignalKind } from "../src/signals/attention.ts";
import { until } from "./helpers.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const START = Date.parse("2027-01-01T12:00:00Z");
const at = (ms: number) => new Date(START + ms).toISOString();
const RESET = at(2 * HOUR);
const DUE = 2 * HOUR + MINUTE;

const SESSION_LIMIT = "You've hit your session limit · resets 2:00pm";
const WEEKLY_LIMIT = "You've hit your weekly limit · resets Mon 12:00am";
const OWN_WAIT = ["Usage limit reached · limit resets 2:00pm", "Continuing automatically at 2:00pm · esc to cancel"];
const MENU = ["What do you want to do?", "", "❯ 1. Stop and wait for limit to reset", "  2. Upgrade your plan", "", "Enter to confirm · Esc to cancel"];

/** A little Claude Code: what it draws, and what it does with what is typed. */
class Agent {
  above: string[] = [`⎿  ${SESSION_LIMIT}`, ""];
  typed = "";
  ghost = "";
  footer = ["⏵⏵ auto mode on (shift+tab to cycle)"];
  /** Drawn instead of the input box. */
  instead: string[] | null = null;
  sent: string[] = [];
  /** An Enter that reached anything but a message. */
  entered = 0;
  /** Everything that was typed. */
  input = "";
  onPaste = () => {};
  onSent = () => {};
  deaf = false;

  rows(): string[] {
    const rule = "─".repeat(60);
    const ghost = this.ghost && !this.typed ? `\x1b[7m${this.ghost[0]}\x1b[27m\x1b[2m${this.ghost.slice(1)}\x1b[22m` : "";
    return [...this.above, ...(this.instead ?? [rule, `❯ ${this.typed}${ghost}`, rule, ...this.footer])];
  }
  take(data: string) {
    this.input += data;
    if (this.deaf) return;
    for (const part of data.split(/(\r)/).filter(Boolean)) {
      if (part !== "\r") {
        this.typed += part.replaceAll(/\x1b\[20[01]~/g, "");
        this.onPaste();
      } else if (this.instead || this.typed === "") this.entered++;
      else {
        this.sent.push(this.typed);
        this.typed = "";
        this.onSent();
      }
    }
  }
}

function setup(t: TestContext, options: { auto?: boolean; rows?: Map<string, Kept>; hook?: boolean; readAgainMs?: number[] } = {}) {
  let time = START;
  const settings = createSettingsStore(openDatabase(":memory:"), { ...defaultSettings(true), autoContinue: options.auto ?? true });
  const agents = new Map<string, Agent>();
  const sessions = new Map<string, Session>();
  const states = new Set<(session: Session, state: HostState) => void>();
  const ends = new Set<(session: Session, why: EndReason) => void>();
  const begins = new Set<(session: Session) => void>();
  const changes = new Set<() => void>();
  const signals = new Set<(id: string, kind: SignalKind, message: string) => void>();
  const subscribe = <T>(all: Set<T>) => (listener: T) => {
    all.add(listener);
    return () => all.delete(listener);
  };
  const change = (id: string, more: Partial<Session>) => void sessions.set(id, { ...sessions.get(id)!, ...more });
  const panes = new Map<string, Agent>();
  let shown: PaneRef | null = null;

  const add = (id: string, more: Partial<Session> = {}): Agent => {
    const agent = new Agent();
    agents.set(id, agent);
    sessions.set(id, {
      id, name: id, named: false, title: null, folder: null, agent: "claude", command: "claude", profileId: null, cwd: "/tmp", status: "running", exitCode: null, signal: null,
      createdAt: at(0), exitedAt: null, place: 1, lastOutputAt: at(0), lastLine: "", cols: 80, rows: 24, viewers: 0, fake: true,
      agentPath: null, agentName: null, attention: null, git: null, project: null, tmux: null, account: "claude", signIn: false, clock: null, switching: null, ...more,
    });
    return agent;
  };
  const screen = (agent: Agent) => ({ cols: 80, rows: 24, data: `\x1b[?2004h${agent.rows().join("\r\n")}` });
  const reach = (id: string): SessionReach | null => {
    const agent = agents.get(id);
    const session = sessions.get(id);
    if (!agent || session?.status !== "running") return null;
    const link = { snapshot: (cb: (taken: unknown) => void) => void setImmediate(() => cb(screen(agent))), input: (data: string) => agent.take(data) } as unknown as HostLink;
    return { link, tmux: session.tmux && { known: null, clientPid: 77 } };
  };

  /** What the account answers when it is asked; `askedAt`: when it was. */
  const usage = { limits: [] as UsageReading["limits"], fails: false, askedAt: [] as number[], accounts: [] as string[], others: {} as Record<string, UsageReading["limits"]> };
  const reading = (account = "claude"): UsageReading => ({ at: new Date(time).toISOString(), plan: null, credits: null, limits: usage.others[account] ?? usage.limits });
  const limit = (name: string, percent: number, resetsAt: string | null) => ({ name, percent, resetsAt, severity: null, active: false });
  usage.limits = [limit("Session", 100, RESET), limit("Week, all models", 40, at(70 * HOUR))];

  const rows = options.rows ?? new Map<string, Kept>();
  const store: ClockStore = { all: () => structuredClone([...rows]), save: (id, kept) => void rows.set(id, structuredClone(kept)), remove: (id) => void rows.delete(id) };
  const log = (message: string) => assert.fail(message);
  const now0 = () => time;
  const stops: LimitStop[] = [];
  const start = () => {
    const manager = { find: (id: string) => sessions.get(id) ?? null, list: () => [...sessions.values()], setClock: (id: string, set: SessionClock | null) => void (sessions.has(id) && change(id, { clock: set })), reach, onHostState: subscribe(states), onEnded: subscribe(ends), onSwitching: subscribe(begins), onChange: subscribe(changes) };
    const attention = { onSignal: subscribe(signals), input: (id: string) => change(id, { attention: null }) };
    const tmux = {
      paneRef: async () => shown,
      paneScreen: async ({ id }: PaneRef) => (panes.has(id) ? { ...screen(panes.get(id)!), cursorRow: 0, bracketedPaste: true } : null),
      typeIntoPane: async ({ id }: PaneRef, text: string | null) => panes.get(id)!.take(text ?? "\r"),
    };
    const readings = {
      get: (): Usage => ({ fake: true, accounts: [{ id: "claude", cli: "claude", name: "Claude", color: null, reading: reading(), problem: null, checking: false }] }),
      since: async (account: string) => {
        usage.askedAt.push(time);
        usage.accounts.push(account);
        return usage.fails ? null : reading(account);
      },
    };
    const messenger = createMessenger({ sessions: manager, attention, tmux, now: now0 });
    const limits = createLimitWatch({ settings, sessions: manager, attention, usage: readings, messenger, saysLimits: () => options.hook ?? true, readAgainMs: options.readAgainMs, log, now: now0 });
    limits.onStopped((stop) => stops.push(stop));
    const clock = createClock({ store, settings, sessions: manager, attention, usage: readings, limits, messenger, log, now: now0, tickMs: 1e9 });
    const close = () => [clock, limits, messenger].forEach((part) => part.close());
    t.after(close);
    return { clock, messenger, close };
  };
  const server = start();
  const now = (id = "a"): SessionClock | null => sessions.get(id)?.clock ?? null;
  const hook = (kind: SignalKind, message = "", id = "a") => {
    change(id, { attention: kind === "clear" ? null : { kind: kind === "needs-input" ? kind : "turn-done", source: "hook", at: at(0), message } });
    signals.forEach((listener) => listener(id, kind, message));
  };
  return {
    settings, sessions, change, add, usage, limit, rows, hook, now, panes, agents, stops,
    server,
    show: (pane: PaneRef | null) => void (shown = pane),
    /** The turn of a session ended on a limit. */
    async stop(id = "a", message = SESSION_LIMIT) {
      const before = now(id);
      hook("limit", message, id);
      await until(() => now(id) !== before, "the limit to be noticed");
    },
    /** Lets the time come, and what is due then happen. */
    async goTo(ms: number) {
      time = START + ms;
      await server.clock.check();
    },
    /** What a switch to another account looks like from here. */
    switching(phase: AccountSwitch["phase"] | null, account = "claude", id = "a") {
      if (phase === "switching") begins.forEach((listener) => listener(sessions.get(id)!));
      change(id, { account, switching: phase && { from: "claude", to: "other", phase, at: at(0), reason: null } });
      changes.forEach((listener) => listener());
    },
    type: (text: string, id = "a") => server.clock.input(id, Buffer.from(text)),
    attention: (attention: Attention | null, id = "a") => change(id, { attention }),
    end(id: string, why: EndReason = "ended") {
      change(id, { status: "exited" });
      ends.forEach((listener) => listener(sessions.get(id)!, why));
    },
    printed(id = "a") {
      change(id, { lastOutputAt: new Date(time).toISOString() });
      states.forEach((listener) => listener(sessions.get(id)!, {} as HostState));
    },
    restart(ms: number) {
      server.close();
      for (const id of sessions.keys()) change(id, { clock: null });
      time = START + ms;
      Object.assign(server, start());
    },
  };
}

const reasonOf = (clock: SessionClock | null) => [clock?.state, clock?.reason];

// ---- by itself ---------------------------------------------------------------------------------------

test("a session that stopped on its session limit gets one message, a minute after the reset", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  assert.deepEqual(s.now(), { state: "set", at: at(DUE), message: "continue working", auto: true, limit: { name: "Session", resetsAt: RESET, session: true }, reason: null });
  await s.goTo(2 * HOUR);
  assert.deepEqual(agent.sent, [], "not before its time");
  s.usage.limits = [s.limit("Session", 0, null)];
  await s.goTo(DUE);
  assert.deepEqual(agent.sent, ["continue working"]);
  assert.equal(s.now(), null);
  assert.equal(s.usage.askedAt.at(-1), START + DUE, "the account was asked again just before");
  await s.goTo(DUE + HOUR);
  assert.deepEqual([agent.sent.length, agent.entered], [1, 0]);
});

test("with the switch off it only shows when the limit resets; the switch also counts for what stopped before", async (t) => {
  const s = setup(t, { auto: false });
  const agent = s.add("a");
  await s.stop();
  assert.deepEqual([s.now()?.state, s.now()?.at, s.now()?.auto], ["limit", RESET, false]);
  s.settings.update({ autoContinue: true });
  assert.deepEqual([s.now()?.state, s.now()?.at, s.now()?.auto], ["set", at(DUE), true]);
  s.settings.update({ autoContinue: false });
  assert.deepEqual([s.now()?.state, s.now()?.at], ["limit", RESET]);
  s.usage.limits = [];
  await s.goTo(DUE);
  assert.equal(agent.input, "");
});

test("a weekly limit is never answered by itself: its date is shown", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  const reset = at(70 * HOUR);
  s.usage.limits = [s.limit("Session", 100, RESET), s.limit("Week, all models", 100, reset)];
  await s.stop("a", WEEKLY_LIMIT);
  assert.deepEqual([s.now()?.state, s.now()?.at, s.now()?.limit?.session], ["limit", reset, false]);
  // …also when the message was about the session, but the week is used up as well
  s.add("b");
  await s.stop("b");
  assert.deepEqual([s.now("b")?.state, s.now("b")?.at], ["limit", reset]);
  await s.goTo(70 * HOUR + 2 * MINUTE);
  assert.equal(agent.input, "");
});

test("no limit is used up: the service was only busy, and nothing is set", async (t) => {
  const s = setup(t);
  s.add("a");
  s.usage.limits = [s.limit("Session", 40, RESET)];
  s.hook("limit", "API Error: Request rejected (429)");
  await until(() => s.usage.askedAt.length === 1, "the account to be asked");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(s.now(), null);
});

test("the limit is still used up after its reset: asked again some times, then left to the person", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.usage.limits = [s.limit("Session", 100, null)];
  for (const more of [0, 1, 2, 4, 8, 16]) await s.goTo(DUE + more * MINUTE);
  assert.equal(s.now()?.state, "set");
  const asked = s.usage.askedAt.length;
  await s.goTo(DUE + 30 * MINUTE);
  assert.deepEqual(reasonOf(s.now()), ["unsent", "limit"]);
  await s.goTo(DUE + 2 * HOUR);
  assert.equal(s.usage.askedAt.length, asked + 1, "and then it is over");
  assert.equal(agent.input, "");
});

test("the limit was used up again meanwhile: it waits for the next reset", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.usage.limits = [s.limit("Session", 100, at(7 * HOUR))];
  await s.goTo(DUE);
  assert.deepEqual([s.now()?.state, s.now()?.at], ["set", at(7 * HOUR + MINUTE)]);
  s.usage.limits = [s.limit("Session", 100, at(12 * HOUR)), s.limit("Week, all models", 100, at(70 * HOUR))];
  await s.goTo(7 * HOUR + MINUTE);
  assert.deepEqual([s.now()?.state, s.now()?.at], ["limit", at(70 * HOUR)], "a week is too long to wait for by itself");
  assert.equal(agent.input, "");
});

test("the account does not answer: nothing is sent", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.usage.fails = true;
  for (const more of [0, 2, 4, 8, 16, 30]) await s.goTo(DUE + more * MINUTE);
  assert.deepEqual(reasonOf(s.now()), ["unsent", "unread"]);
  assert.equal(agent.input, "");
});

test("the limit comes straight back: no loop", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.usage.limits = [];
  agent.onSent = () => s.hook("clear");
  await s.goTo(DUE);
  assert.equal(agent.sent.length, 1);
  s.usage.limits = [s.limit("Session", 100, at(7 * HOUR))];
  await s.stop();
  assert.deepEqual([...reasonOf(s.now()), s.now()?.at], ["limit", "again", at(7 * HOUR)]);
  s.settings.update({ autoContinue: false });
  s.settings.update({ autoContinue: true });
  s.usage.limits = [];
  await s.goTo(7 * HOUR + 2 * MINUTE);
  assert.equal(agent.sent.length, 1);
});

test("the next limit, hours later, is answered again; one the person said no to is not", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.usage.limits = [];
  await s.goTo(DUE);
  await s.goTo(6 * HOUR);
  s.usage.limits = [s.limit("Session", 100, at(7 * HOUR))];
  await s.stop();
  assert.equal(s.now()?.state, "set");
  s.server.clock.cancel("a");
  assert.equal(s.now(), null);
  await s.stop();
  assert.equal(s.now()?.state, "limit");
  s.usage.limits = [];
  await s.goTo(7 * HOUR + MINUTE);
  assert.equal(agent.sent.length, 1);
});

test("several sessions of one account go one after the other", async (t) => {
  const s = setup(t);
  const agents = ["a", "b", "c"].map((id) => s.add(id));
  for (const id of ["a", "b", "c"]) await s.stop(id);
  s.usage.limits = [];
  const sent = () => agents.map((agent) => agent.sent.length);
  await s.goTo(DUE);
  assert.deepEqual(sent(), [1, 0, 0]);
  await s.goTo(DUE + 10 * SECOND);
  assert.deepEqual(sent(), [1, 0, 0]);
  await s.goTo(DUE + 20 * SECOND);
  await s.goTo(DUE + 40 * SECOND);
  assert.deepEqual(sent(), [1, 1, 1]);
});

// ---- Claude Code's own wait ------------------------------------------------------------------------------

test("Claude Code waits by itself: TDZ keeps out of it, and only steps in when it did not continue", async (t) => {
  const s = setup(t);
  const [agent, other] = [s.add("a"), s.add("b")];
  agent.footer = other.footer = OWN_WAIT;
  await s.stop("a");
  await s.stop("b");
  assert.deepEqual([s.now()?.state, s.now()?.at, s.now()?.auto], ["claude", RESET, true]);
  s.usage.limits = [];
  await s.goTo(DUE);
  agent.footer = other.footer = ["Usage limit reached", "Continuing shortly · esc to cancel"];
  await s.goTo(2 * HOUR + 3 * MINUTE);
  assert.equal(agent.input + other.input, "", "it still says it will");
  s.hook("clear", "", "a"); // it went on: a prompt was sent
  assert.equal(s.now("a"), null);
  other.footer = ["Your usage limit has reset · press Enter to continue"]; // it did not: the computer slept
  await s.goTo(2 * HOUR + 4 * MINUTE);
  assert.deepEqual([agent.sent, other.sent], [[], ["continue working"]]);
});

test("the person calls Claude Code's wait off: nothing is sent in its place", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  agent.footer = OWN_WAIT;
  await s.stop();
  s.type("\x1b");
  agent.footer = ["Automatic continue cancelled"];
  await s.goTo(10 * SECOND);
  assert.deepEqual([s.now()?.state, s.now()?.auto], ["limit", false]);
  s.usage.limits = [];
  await s.goTo(DUE);
  assert.equal(agent.input, "");
});

test("a message set by hand does not go out on top of Claude Code's own wait either", async (t) => {
  const s = setup(t, { auto: false });
  const agent = s.add("a");
  agent.footer = OWN_WAIT;
  s.usage.limits = [];
  await s.server.clock.set("a", { afterMs: 0 });
  await s.goTo(SECOND + 5 * SECOND);
  assert.equal(s.now()?.state, "claude");
  assert.equal(agent.input, "");
});

// ---- never into anything but an empty prompt -----------------------------------------------------------------

const NEVER: [string, (agent: Agent, s: ReturnType<typeof setup>) => void, string][] = [
  ["the limit's menu", (agent) => (agent.instead = MENU), "asking"],
  ["a menu under an empty input box", (agent) => (agent.footer = MENU), "asking"],
  ["a permission question", (agent) => (agent.instead = ["Bash command", "  rm -rf build", "Do you want to proceed?", "❯ 1. Yes", "  2. No"]), "asking"],
  ["a question only a hook told of", (_agent, s) => s.attention({ kind: "needs-input", source: "hook", at: at(0), message: "" }), "asking"],
  ["text the person typed and did not send", (agent) => (agent.typed = "wait, first"), "typed"],
  ["text in several rows", (agent) => (agent.instead = ["─".repeat(60), "❯ ", "  and then", "─".repeat(60)]), "typed"],
  ["a screen without an input box", (agent) => (agent.instead = ["$ "]), "unclear"],
  ["a shell command being typed", (agent) => (agent.instead = ["─".repeat(60), "! rm -rf build", "─".repeat(60)]), "unclear"],
  ["a list to choose from between two lines", (agent) => (agent.instead = ["─".repeat(60), "❯ 1. Red", "  2. Green", "─".repeat(60)]), "typed"],
  ["a working agent whose line above the box is all that says so", (agent) => (agent.above.push("✶ Fixing the checkout… (18s · ↓ 2.5k tokens)", ""), (agent.footer = ["⏵⏵ auto mode on · 2 background tasks · ↓ to ma…"])), "gone"],
  ["a footer cut off where it may say that it works", (agent) => (agent.footer = ["⏵⏵ auto mode on · 12 background tasks · es…"]), "unclear"],
  ["a list of agents where one is chosen", (agent) => (agent.footer = ["⏵⏵ auto mode on · 2 background tasks", "", "❯ ⏺ main", "  ◯ general-purpose  Reading… 3s"]), "asking"],
  ["a session that went on without TDZ hearing of it", (agent) => (agent.above = ["⏺ All done."]), "unclear"],
];
for (const [what, arrange, reason] of NEVER) {
  test(`nothing is typed into ${what}`, async (t) => {
    const s = setup(t);
    const agent = s.add("a");
    await s.stop();
    arrange(agent, s);
    s.usage.limits = [];
    for (let i = 0; i < 14; i++) await s.goTo(DUE + i * 15 * SECOND);
    assert.deepEqual(reason === "gone" ? [s.now(), agent.input] : [...reasonOf(s.now()), agent.input], reason === "gone" ? [null, ""] : ["unsent", reason, ""]);
  });
}

test("a working agent: the automatic message is dropped, one set by hand waits a little and is given up", async (t) => {
  const s = setup(t);
  const [agent, other] = [s.add("a"), s.add("b")];
  await s.stop("a");
  await s.server.clock.set("b", { at: at(DUE) });
  agent.footer = other.footer = ["⏵⏵ auto mode on · esc to interrupt"];
  s.usage.limits = [];
  await s.goTo(DUE);
  assert.equal(s.now("a"), null);
  assert.equal(s.now("b")?.state, "set");
  for (let i = 1; i < 14; i++) await s.goTo(DUE + i * 15 * SECOND);
  assert.deepEqual([...reasonOf(s.now("b")), agent.input + other.input], ["unsent", "working", ""]);
});

test("a footer that is cut off could hide that Claude Code waits by itself: it gets its turn first, then the message goes out", async (t) => {
  const s = setup(t);
  const [agent, hand] = [s.add("a"), s.add("b", { account: "other" })];
  await s.stop("a");
  await s.server.clock.set("b", { at: at(DUE) });
  agent.footer = hand.footer = ["⏵⏵ auto mode on · 2 background tasks · ↓ to ma…"];
  s.usage.limits = [];
  const sentAt: number[] = [];
  agent.onSent = hand.onSent = () => void sentAt.push(minute);
  let minute = 0;
  for (let i = 0; i < 14; i++) await s.goTo((minute = DUE + i * 15 * SECOND));
  assert.deepEqual([agent.sent, hand.sent, sentAt], [["continue working"], ["continue working"], [DUE + 2 * MINUTE, DUE + 3 * MINUTE]]);
});

test("a session that printed something a moment ago is waited for", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.usage.limits = [];
  s.change("a", { lastOutputAt: at(DUE - SECOND) });
  await s.goTo(DUE);
  assert.equal(agent.input, "");
  await s.goTo(DUE + 15 * SECOND);
  assert.deepEqual(agent.sent, ["continue working"]);
});

test("a status line that repaints all the time is not work; anything that changes above the box is", async (t) => {
  const s = setup(t);
  const [agent, busy] = [s.add("a"), s.add("b", { account: "other" })];
  await s.stop("a");
  await s.stop("b");
  s.usage.limits = [];
  for (let i = 0; i < 14; i++) {
    for (const id of ["a", "b"]) s.change(id, { lastOutputAt: at(DUE + i * 15 * SECOND - SECOND) });
    agent.footer = [`12:00:${i}`];
    busy.above = [`⎿  ${SESSION_LIMIT}`, `✻ Thinking ${i}`, ""];
    await s.goTo(DUE + i * 15 * SECOND);
  }
  assert.deepEqual([agent.sent, busy.input, ...reasonOf(s.now("b"))], [["continue working"], "", "unsent", "working"]);
});

test("a gray suggestion in the box is not text the person typed", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  agent.ghost = "run the tests";
  await s.stop();
  s.usage.limits = [];
  await s.goTo(DUE);
  assert.deepEqual(agent.sent, ["continue working"]);
});

test("a question comes up between the text and the Enter: no Enter", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.usage.limits = [];
  agent.onPaste = () => (agent.instead = MENU);
  await s.goTo(DUE);
  assert.deepEqual([...reasonOf(s.now()), agent.entered, agent.sent.length], ["unsent", "unconfirmed", 0, 0]);
  await s.goTo(DUE + HOUR);
  assert.equal(agent.entered, 0);
});

test("the person types while the message is on its way: no Enter", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.usage.limits = [];
  agent.onPaste = () => s.type("x");
  await s.goTo(DUE);
  assert.deepEqual([s.now(), agent.entered, agent.sent.length], [null, 0, 0]);
});

// ---- what takes it off --------------------------------------------------------------------------------------

test("typing takes it off; looking, scrolling and answering a question do not", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.type("\x1b[I\x1b[<64;10;10M");
  s.attention({ kind: "needs-input", source: "screen", at: at(0), message: "" });
  s.type("1");
  assert.equal(s.now()?.state, "set");
  s.attention(null);
  s.type("n");
  assert.equal(s.now(), null);
  s.usage.limits = [];
  await s.goTo(DUE);
  assert.equal(agent.input, "");
});

test("a prompt sent elsewhere and the session's end take it off; only being detached from tmux does not", async (t) => {
  const s = setup(t);
  for (const id of ["a", "b", "c"]) s.add(id, { tmux: { name: `tdz-${id}`, role: "launch" } });
  for (const id of ["a", "b", "c"]) await s.stop(id);
  s.hook("clear", "", "a");
  s.end("b");
  s.end("c", "detached");
  assert.deepEqual([s.now("a"), s.now("b"), s.now("c")?.state], [null, null, "set"]);
  assert.equal(s.rows.has("b"), false);
  s.usage.limits = [];
  for (let i = 0; i < 14; i++) await s.goTo(DUE + i * 15 * SECOND);
  assert.deepEqual(reasonOf(s.now("c")), ["unsent", "unclear"]);
  assert.equal([...s.agents.values()].map((agent) => agent.input).join(""), "");
});

test("typed a prompt while the account was still being asked: nothing is set", async (t) => {
  const s = setup(t);
  s.add("a");
  s.hook("limit", SESSION_LIMIT);
  s.hook("clear");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(s.now(), null);
});

// ---- together with a switch to another account --------------------------------------------------------------------

test("while a switch is waiting or under way nothing is sent, noticed or given up", async (t) => {
  for (const phase of ["waiting", "switching"] as const) {
    const s = setup(t);
    const agent = s.add("a");
    await s.stop();
    s.switching(phase);
    s.usage.limits = [];
    for (let i = 0; i < 14; i++) await s.goTo(DUE + i * 15 * SECOND);
    assert.deepEqual([agent.input, s.now()?.state], ["", "set"]);
    assert.equal(await s.server.messenger.send("a", "hello"), "switching");
    assert.equal(s.stops.length, 1);
    s.switching("failed"); // it stays where it is: what was known still holds
    await s.goTo(DUE + 5 * MINUTE);
    assert.deepEqual(agent.sent, ["continue working"]);
  }
});

test("in the other account the old one's limit means nothing; a message for a time of day stays", async (t) => {
  const s = setup(t);
  const [a, b, c] = [s.add("a"), s.add("b"), s.add("c")];
  await s.stop("a");
  await s.server.clock.set("b", { at: at(DUE) });
  await s.server.clock.set("c", { atReset: true });
  for (const id of ["a", "b", "c"]) {
    s.switching("switching", "claude", id);
    s.switching("switching", "other", id);
    assert.equal(s.now(id)?.state, "set", "nothing changes before it is there");
    s.switching("opened", "other", id);
  }
  assert.deepEqual([s.now("a"), s.now("b")?.state, s.now("c")], [null, "set", null]);
  assert.deepEqual([s.rows.get("a")?.account, s.rows.get("a")?.seen], ["other", null]);
  s.usage.others.other = [s.limit("Session", 10, at(4 * HOUR))]; // (the old account's is still used up)
  await s.goTo(DUE);
  assert.deepEqual([a.input, b.sent, c.input], ["", ["continue working"], ""]);
});

test("a session that was moved while the server was down", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.change("a", { account: "other" });
  s.usage.limits = [];
  s.restart(DUE);
  await s.goTo(DUE);
  assert.deepEqual([s.now(), agent.input], [null, ""]);
});

test("the limit of the account it runs in now, also when that one stops it as well", async (t) => {
  const s = setup(t);
  s.add("a");
  await s.stop();
  s.switching("opened", "other");
  s.usage.others.other = [s.limit("Session", 100, at(4 * HOUR))];
  await s.stop();
  assert.deepEqual([s.now()?.state, s.now()?.at], ["set", at(4 * HOUR + MINUTE)]);
  assert.deepEqual(s.stops.map(({ account, limit, hook, waiting }) => [account, limit.resetsAt, hook, waiting]), [["claude", RESET, true, false], ["other", at(4 * HOUR), true, false]]);
});

test("the turn it waited for ends on the limit: told only if the switch comes to nothing", async (t) => {
  const s = setup(t);
  s.add("a");
  s.add("b");
  for (const id of ["a", "b"]) {
    s.switching("waiting", "claude", id);
    s.hook("limit", SESSION_LIMIT, id);
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual([s.stops, s.usage.askedAt], [[], []]);
  s.switching("failed", "claude", "a");
  s.switching("opened", "other", "b");
  await until(() => s.now("a") !== null, "the limit to be noticed");
  assert.deepEqual([s.now("a")?.state, s.now("b"), s.stops.length], ["set", null, 1]);
});

test("the switch begins while the message is on its way: no Enter", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.usage.limits = [];
  agent.onPaste = () => s.switching("waiting");
  await s.goTo(DUE);
  assert.deepEqual([agent.entered, agent.sent], [0, []]);
});

test("what Claude Code asks when it is opened in another account gets nothing typed, whatever its words", async (t) => {
  const questions = [
    ["This session belongs to another account", "", "  ❯ Exit", "    Change login", "    Continue in a copy"],
    ["Resume this conversation?", "", "❯ 1. Resume from summary (instant, recommended)", "  2. Resume full session as-is", "", "Enter to confirm · Esc to cancel"],
    ["─".repeat(60), " Something nobody has seen yet", "", " ❯ One way", "   The other way", "─".repeat(60)],
  ];
  for (const question of questions) {
    const s = setup(t, { auto: false });
    const agent = s.add("a");
    s.usage.limits = [];
    agent.above = ["─".repeat(60), "❯ an older prompt", ""];
    agent.instead = question;
    assert.notEqual(await s.server.messenger.judge("a"), null);
    assert.notEqual(await s.server.messenger.send("a", "hello"), "sent");
    await s.server.clock.set("a", { afterMs: 0 });
    for (let i = 0; i < 14; i++) await s.goTo(MINUTE + i * 15 * SECOND);
    assert.deepEqual([s.now()?.state, agent.input], ["unsent", ""], question[0]);
  }
});

test("Enter brings up a question instead of sending the message: that is said, and nothing follows", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.usage.limits = [];
  agent.onSent = () => (agent.instead = ["This session belongs to another account", "  ❯ Exit", "    Continue in a copy"]);
  await s.goTo(DUE);
  assert.deepEqual([...reasonOf(s.now()), agent.sent.length], ["unsent", "asking", 1]);
  await s.goTo(DUE + HOUR);
  assert.deepEqual([agent.sent.length, agent.entered], [1, 0]);
});

// ---- across a restart -----------------------------------------------------------------------------------------

test("it survives a restart; a little late is sent, much too late is not", async (t) => {
  for (const [late, sent] of [[20 * MINUTE, 1], [31 * MINUTE, 0]] as const) {
    const s = setup(t);
    const agent = s.add("a");
    await s.stop();
    s.usage.limits = [];
    s.restart(DUE + late);
    assert.equal(s.now()?.state, "set");
    await s.goTo(DUE + late);
    assert.equal(agent.sent.length, sent);
    assert.deepEqual(reasonOf(s.now()), sent ? [undefined, undefined] : ["unsent", "missed"]);
  }
});

test("the computer sleeps between two tries: much too late is not sent either", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  await s.goTo(DUE);
  assert.equal(s.now()?.state, "set");
  s.usage.limits = [];
  await s.goTo(DUE + 5 * HOUR);
  assert.deepEqual([...reasonOf(s.now()), agent.input], ["unsent", "missed", ""]);
});

test("sent once already: a restart does not send it again, nor does the same limit", async (t) => {
  const s = setup(t);
  const agent = s.add("a");
  await s.stop();
  s.usage.limits = [];
  await s.goTo(DUE);
  s.restart(DUE + 5 * SECOND);
  await s.goTo(DUE + MINUTE);
  s.usage.limits = [s.limit("Session", 100, at(2 * HOUR + 5 * MINUTE))];
  await s.stop();
  s.usage.limits = [];
  await s.goTo(2 * HOUR + 7 * MINUTE);
  assert.equal(agent.sent.length, 1);
});

test("a session that ended while the server was down has no clock any more", async (t) => {
  const s = setup(t);
  s.add("a");
  await s.stop();
  s.change("a", { status: "exited" });
  s.restart(DUE);
  assert.deepEqual([s.now(), s.rows.size], [null, 0]);
});

// ---- by hand ---------------------------------------------------------------------------------------------------

test("by hand: any message at any time, one line that cannot be a command", async (t) => {
  const s = setup(t, { auto: false });
  const agent = s.add("a");
  const set = (body: unknown) => s.server.clock.set("a", body);
  const refused = (body: unknown) => assert.rejects(set(body), (err: unknown) => err instanceof ApiFailure && err.status === 400, JSON.stringify(body));
  for (const message of ["", "  ", "/clear", "!rm x", "#note", "?", 7, "x".repeat(301)]) await refused({ afterMs: MINUTE, message });
  for (const time of [{}, { at: "soon" }, { at: at(-HOUR) }, { afterMs: 40 * 24 * HOUR }, { afterMs: 1, at: RESET }, { atReset: false }]) await refused(time);
  s.usage.limits = [s.limit("Session", 60, RESET)];
  await set({ atReset: true });
  assert.deepEqual([s.now()?.at, s.now()?.limit?.name, s.now()?.auto], [at(DUE), "Session", false]);
  await set({ afterMs: 30 * MINUTE, message: "run\nthe tests;" });
  assert.deepEqual([s.now()?.state, s.now()?.at, s.now()?.message, s.now()?.limit], ["set", at(30 * MINUTE), "run the tests;", null]);
  await s.goTo(30 * MINUTE);
  assert.deepEqual(agent.sent, ["run the tests;"]);
});

test("by hand, with the limit used up at that time: held back, and said when it resets", async (t) => {
  const s = setup(t, { auto: false });
  const agent = s.add("a");
  await s.server.clock.set("a", { afterMs: 30 * MINUTE });
  await s.goTo(30 * MINUTE);
  assert.deepEqual([...reasonOf(s.now()), s.now()?.limit?.resetsAt, agent.input], ["unsent", "limit", RESET, ""]);
});

test("by hand in a tmux session TDZ is attached to: the pane that was shown then, or none", async (t) => {
  const s = setup(t, { auto: false });
  const client = s.add("a", { agent: "custom", account: null, tmux: { name: "work", role: "attach" } });
  const claude = new Agent();
  const shell = Object.assign(new Agent(), { instead: ["$ "] });
  s.panes.set("%1", claude).set("%2", shell);
  s.show({ id: "%2", pid: 2 });
  await assert.rejects(s.server.clock.set("a", { afterMs: MINUTE }), (err: unknown) => err instanceof ApiFailure && err.status === 409);
  s.show({ id: "%1", pid: 1 });
  await s.server.clock.set("a", { afterMs: MINUTE });
  s.show({ id: "%2", pid: 2 }); // the person looks at another pane meanwhile
  await s.goTo(MINUTE);
  assert.deepEqual([claude.sent, shell.input, client.input], [["continue working"], "", ""]);

  await s.server.clock.set("a", { afterMs: MINUTE }).catch(() => {});
  s.show({ id: "%1", pid: 1 });
  await s.server.clock.set("a", { afterMs: MINUTE });
  s.panes.delete("%1"); // its pane is closed
  for (let i = 0; i < 14; i++) await s.goTo(2 * MINUTE + i * 15 * SECOND);
  assert.deepEqual([...reasonOf(s.now()), shell.input + client.input], ["unsent", "unclear", ""]);
});

// ---- without the hook --------------------------------------------------------------------------------------------

test("a session without the hook is looked at once it is quiet, and its account has to agree", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = async () => {
    for (let i = 0; i < 50; i++) {
      t.mock.timers.tick(1); // (the terminal that reads the screen works with timers of its own)
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const s = setup(t, { hook: false });
  const agent = s.add("a");
  const quiet = async () => {
    s.printed();
    t.mock.timers.tick(10 * SECOND);
    await settle();
  };
  s.usage.limits = [s.limit("Session", 60, RESET)];
  await quiet();
  assert.deepEqual([s.usage.askedAt.length, s.now()], [1, null], "a conversation about limits is not a limit");
  s.usage.limits = [s.limit("Session", 100, RESET)];
  await s.goTo(11 * MINUTE);
  await quiet();
  assert.deepEqual([s.now()?.state, s.now()?.at], ["set", at(DUE)]);
  s.type("x");
  await s.goTo(22 * MINUTE);
  await quiet();
  assert.equal(s.now(), null, "typed in: not set again for the same limit");
  assert.equal(agent.input, "");
});

test("the usage cannot be read when it stops: asked again some minutes later, unless the person goes on", async (t) => {
  const s = setup(t, { readAgainMs: [200, 200] });
  for (const id of ["a", "b"]) s.add(id);
  s.usage.fails = true;
  for (const id of ["a", "b"]) await s.stop(id);
  assert.deepEqual([s.now()?.state, s.now()?.at, s.now()?.limit?.session], ["limit", null, true]);
  s.hook("clear", "", "b");
  await until(() => s.usage.askedAt.length === 3, "the second try");
  assert.deepEqual([s.now()?.at, s.usage.askedAt.length], [null, 3], "only for the one that still stands there");
  s.usage.fails = false;
  await until(() => s.now()?.state === "set", "the third try");
  assert.deepEqual([s.now()?.at, s.now("b"), s.stops.length], [at(DUE), null, 3]);
});

test("without the hook: once its message is gone from the screen the limit is no longer shown", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup(t, { hook: false, auto: false });
  const agent = s.add("a");
  const quiet = async () => {
    s.printed();
    t.mock.timers.tick(10 * SECOND);
    for (let i = 0; i < 50; i++) {
      t.mock.timers.tick(1);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  await quiet();
  assert.equal(s.now()?.state, "limit");
  assert.deepEqual(s.stops.map(({ hook }) => hook), [false]);
  agent.above = ["⏺ All done."];
  await s.goTo(3 * HOUR);
  await quiet();
  assert.equal(s.now(), null);
});

// ---- the rules on their own ------------------------------------------------------------------------------------------

const seen = (rows: string[], cursorRow = 0): Look => ({ rows, solid: rows, cursorRow, bracketedPaste: true });

test("the input box is found in the stand-in's look as well; its question and other agents' prompts are none", () => {
  const read = (name: keyof typeof screens) => {
    const { typed, busy, limit } = readPrompt(seen([...screens[name].rows], screens[name].cursorRow)) ?? { typed: null, busy: null, limit: null };
    return { typed, busy, limit };
  };
  assert.deepEqual(read("claudeIdle"), { typed: "", busy: null, limit: null });
  assert.deepEqual(read("claudeDeclined"), { typed: "", busy: null, limit: null });
  for (const name of ["claudeAsking", "codexIdle", "codexAsking", "opencodeIdle", "opencodeAsking", "shellAsking"] as const) assert.ok(read(name).typed !== "" || read(name).busy !== null, name);
});

// Screens of the real Claude Code (2.1.355) in 51 columns, words replaced.
const LINE51 = "─".repeat(51);
const box51 = (above: string[], ...footer: string[]) => [...above, "", LINE51, "❯ ", LINE51, ...footer];
const AGENTS = ["", "  ⏺ main", "  ◯ general-purpose  Wa… 2m 14s · ↓ 121.9k tokens"];
const SAID = ["⏺ The report is on its way. I will look", "  until it lands."];
const LIMIT51 = [...SAID, `  ⎿  ${SESSION_LIMIT}`, "     /upgrade to increase your usage limit."];
const REAL: [string, string[], Prompt["busy"], boolean][] = [
  ["working", box51(["✶ Pondering… (48s · thinking some more)"], "  ⏵⏵ auto mode on · 1 shell · esc to interrupt ·…"), "working", true],
  ["working, the footer cut within its last word", box51(["✻ Pondering… (48s · ↓ 2.5k tokens)"], "  ⏵⏵ auto mode on · /tasks to see everything · es…"), "working", false],
  ["working, with agents in the background", box51(["✢ Pondering… (51s · ↓ 5.8k tokens)"], "  ⏵⏵ auto mode on · 2 background tasks · esc to …", ...AGENTS), "working", false],
  ["the turn is over, agents go on in the background", box51(SAID, "  ⏵⏵ auto mode on · 2 background tasks · ↓ to ma…", ...AGENTS), null, false],
  // and made from them, for what was not met
  ["working, the line above the box cut off", box51(["✳ Pondering… (1m 2s · ↓ 2.5…"], "  ⏵⏵ auto mode on · 2 background tasks · ↓ to ma…"), "working", false],
  ["working on a long task, which takes two rows", box51(["✽ Moving the whole of the checkout form to the", "  new library… (1m 2s · ↓ 2.5k tokens)", "  ⎿  ◻ Then the tests"], "  ⏵⏵ auto mode on"), "working", false],
  ["working with tasks and a queued message under the line", box51(["· Pondering…", "  ⎿  ◼ One", "     ◻ Two", "", "  ❯ and then this"], "  ⏵⏵ auto mode on"), "working", false],
  ["over, and says how long it took", box51([...SAID, "", "✻ Worked for 2m 3s"], "  ⏵⏵ auto mode on (shift+tab to cycle)"), null, false],
  ["over, and that is cut off", box51([...SAID, "", "✻ Worked for 2m 3s · 2 background tasks still ru…"], "  ⏵⏵ auto mode on · 2 background tasks · ↓ to ma…"), null, false],
  ["an old line further up, left there by a resize", box51(["✻ Pondering… (48s · ↓ 2.5k tokens)", ...SAID], "  ⏵⏵ auto mode on"), null, false],
  ["stopped on the limit", box51(LIMIT51, "  ⏵⏵ auto mode on (shift+tab to cycle)"), null, false],
  ["stopped on the limit, the footer cut off", box51(LIMIT51, "  ⏵⏵ auto mode on · 2 background tasks · ↓ to ma…", ...AGENTS), null, true],
  ["waiting for the reset", box51(LIMIT51, "  Usage limit reached · limit resets 3:45pm", "  Continuing automatically at 3:45pm · esc to can…"), "waiting", true],
  ["waiting, cut off where it could go on with the word for working", box51(LIMIT51, "  Continuing automatically at Mon 3:45pm · esc to…"), "waiting", true],
  ["waiting, behind something else", box51(LIMIT51, "  ⏵⏵ bypass permissions on · 1 shell · continuing…"), "waiting", true],
  ["waiting, said above the box", box51([...LIMIT51, "", "  Continuing automatically at 3:45pm"], "  ⏵⏵ auto mode on"), "waiting", false],
  ["continued by itself, as the conversation says", box51([...SAID, "  Usage limit reset · Continuing automatically"], "  ⏵⏵ auto mode on"), null, false],
  ["nothing of the last item is left", box51(SAID, "  ⏵⏵ auto mode on · 1 monitor · 2 more shells ·…"), null, true],
  ["a menu's keys, cut off", box51(SAID, "  ↑/↓ to choose · space to mark the row · enter t…"), "asking", false],
  ["a menu's keys over two rows", box51(SAID, "  ↑/↓ to choose · space to mark the row · Enter", "  to confirm"), "asking", false],
];
for (const [what, rows, busy, mayHideWait] of REAL) {
  test(`in 51 columns: ${what}`, () => {
    assert.ok(rows.every((row) => row.length <= 51), "fits");
    const prompt = readPrompt(seen([...rows, "", ""], rows.indexOf("❯ ")));
    assert.deepEqual([prompt?.typed, prompt?.busy, prompt?.mayHideWait, prompt?.limit], ["", busy, mayHideWait, rows.some((row) => row.includes("hit your")) ? "hit your session limit" : null]);
  });
}

test("in any width the cut footer of a working session is never taken for a free one, and that of an idle one only holds a message up", () => {
  for (let cols = 36; cols <= 80; cols++) {
    const cut = (row: string) => (row.length <= cols ? row : row.slice(0, cols - 1).trimEnd() + "…");
    const at = (above: string[], footer: string[]) => readPrompt(seen([...above.map(cut), "", "─".repeat(cols), "❯ ", "─".repeat(cols), ...footer.map(cut)]));
    assert.equal(at(["✻ Pondering… (1m 48s · ↓ 12.5k tokens)"], ["  ⏵⏵ bypass permissions on · 2 background tasks · esc to interrupt"])?.busy, "working", `${cols}`);
    assert.equal(at(LIMIT51.slice(2), ["  Usage limit reached · limit resets 3:45pm", "  Continuing automatically at 3:45pm · esc to cancel"])?.busy, "waiting", `${cols}`);
    assert.equal(at(SAID, ["  ⏵⏵ bypass permissions on · 2 background tasks · ↓ to manage"])?.busy, null, `${cols}`);
    const behind = at(LIMIT51.slice(2), ["  ⏵⏵ bypass permissions on · 2 shells · Continuing automatically at 3:45pm"])!;
    assert.ok(behind.busy !== null || behind.mayHideWait, `${cols}`);
  }
});

test("a message is found again in a narrow box, and a line with a long name on it is still its edge", () => {
  const message = "please go on with the checkout form, then run all of the tests and tell me which of them fail; do not push anything before I have looked at it";
  const rows = (message.match(/.{1,36}(\s|$)/g) ?? []).map((row, i) => (i === 0 ? "❯ " : "  ") + row.trim());
  const prompt = readPrompt(seen([...SAID, "", "── a rather long name here " + "─".repeat(13), ...rows, "─".repeat(40)]));
  assert.ok(rows.length > 3 && prompt !== null && holds(prompt, message));
});

test("which limit it is, and when it resets", () => {
  const limits = [
    { name: "Session", percent: 100, resetsAt: RESET, severity: null, active: true },
    { name: "Week, all models", percent: 30, resetsAt: at(70 * HOUR), severity: null, active: false },
    { name: "Week, Opus", percent: 100, resetsAt: at(60 * HOUR), severity: null, active: false },
  ];
  const reading: UsageReading = { at: at(0), plan: null, credits: null, limits };
  assert.deepEqual(["session", "weekly", "opus", null], [SESSION_LIMIT, WEEKLY_LIMIT, "You've hit your Opus limit · resets 3pm", "API Error: 429"].map(namedLimit));
  assert.equal(blockingLimit(reading, START)?.name, "Session", "a limit of one model alone does not stop the others");
  assert.equal(blockingLimit(reading, START, "opus")?.name, "Week, Opus");
  assert.equal(blockingLimit(reading, START, "weekly")?.name, "Session");
  assert.equal(blockingLimit(reading, START, "weekly", true)?.name, "Week, all models");
  assert.equal(blockingLimit(reading, START + 3 * HOUR), null);
  assert.deepEqual(blockingLimit({ ...reading, at: at(2 * HOUR + SECOND) }, START + 3 * HOUR), { name: "Session", resetsAt: null, session: true }, "read after its reset, and still used up");
  assert.equal(nextReset(reading, START)?.resetsAt, RESET);
  assert.equal(nextReset(reading, START + 3 * HOUR), null);
  assert.equal(nextReset(null, START), null);
});
