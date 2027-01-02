// For the clock's tests: a stand-in for the manager whose sessions are a few lines of Claude Code (an input box that takes a
// paste and an Enter, a menu that would take the Enter too), with the accounts they run in, and a time that is set by hand.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { AccountSwitch, Attention, Session, SessionClock, Usage, UsageReading } from "../../shared/api.ts";
import { createClock } from "../src/clock/index.ts";
import { createMessenger } from "../src/clock/messenger.ts";
import { createLimitWatch } from "../src/clock/notice.ts";
import type { LimitStop } from "../src/clock/notice.ts";
import type { ClockStore, Kept } from "../src/clock/store.ts";
import type { PaneRef } from "../src/tmux/index.ts";
import { openDatabase } from "../src/db/database.ts";
import { createSettingsStore, defaultSettings } from "../src/db/settings.ts";
import type { HostLink, HostState } from "../src/sessions/host.ts";
import type { EndReason, SessionReach } from "../src/sessions/manager.ts";
import type { SignalKind } from "../src/signals/attention.ts";
import { until } from "./helpers.ts";

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const START = Date.parse("2027-01-01T12:00:00Z");
export const at = (ms: number) => new Date(START + ms).toISOString();
export const RESET = at(2 * HOUR);
export const DUE = 2 * HOUR + MINUTE;

export const SESSION_LIMIT = "You've hit your session limit · resets 2:00pm";
export const WEEKLY_LIMIT = "You've hit your weekly limit · resets Mon 12:00am";
export const OWN_WAIT = ["Usage limit reached · limit resets 2:00pm", "Continuing automatically at 2:00pm · esc to cancel"];
export const MENU = ["What do you want to do?", "", "❯ 1. Stop and wait for limit to reset", "  2. Upgrade your plan", "", "Enter to confirm · Esc to cancel"];

/** A little Claude Code: what it draws, and what it does with what is typed. */
export class Agent {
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

export function setup(t: TestContext, options: { auto?: boolean; move?: boolean; rows?: Map<string, Kept>; hook?: boolean; readAgainMs?: number[] } = {}) {
  let time = START;
  const settings = createSettingsStore(openDatabase(":memory:"), { ...defaultSettings(true), autoContinue: options.auto ?? true, autoSwitch: options.move ?? false });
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
  /** The accounts there are, what stands against a switch, what Claude listed last, whether a command of it runs, and the switches that were asked for. */
  const world = { accounts: ["claude", "other"], problem: null as string | null, closed: [] as string[], listed: null as string[] | null, commands: false as boolean | null, refuses: false, switches: [] as [string, string][], questions: [] as string[] };

  const add = (id: string, more: Partial<Session> = {}): Agent => {
    const agent = new Agent();
    agents.set(id, agent);
    sessions.set(id, {
      id, name: id, named: false, title: null, folder: null, agent: "claude", command: "claude", profileId: null, cwd: "/tmp", status: "running", exitCode: null, signal: null,
      createdAt: at(0), exitedAt: null, place: 1, lastOutputAt: at(0), lastLine: "", cols: 80, rows: 24, viewers: 0, fake: true,
      agentPath: null, agentName: null, attention: null, git: null, project: null, tmux: null, account: "claude", signIn: false, clock: null, switching: null, moved: null, atLimit: { autoSwitch: null, autoContinue: null }, ...more,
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
  const usage = { limits: [] as UsageReading["limits"], fails: false, down: [] as string[], askedAt: [] as number[], accounts: [] as string[], others: {} as Record<string, UsageReading["limits"]> };
  const reading = (account = "claude"): UsageReading => ({ at: new Date(time).toISOString(), plan: null, credits: null, limits: usage.others[account] ?? usage.limits });
  const limit = (name: string, percent: number, resetsAt: string | null) => ({ name, percent, resetsAt, severity: null, active: false });
  usage.limits = [limit("Session", 100, RESET), limit("Week, all models", 40, at(70 * HOUR))];

  const rows = options.rows ?? new Map<string, Kept>();
  const store: ClockStore = { all: () => structuredClone([...rows]), save: (id, kept) => void rows.set(id, structuredClone(kept)), remove: (id) => void rows.delete(id) };
  const log = (message: string) => void (world.refuses || assert.fail(message));
  const now0 = () => time;
  const stops: LimitStop[] = [];
  const start = () => {
    const manager = { find: (id: string) => sessions.get(id) ?? null, list: () => [...sessions.values()], setClock: (id: string, set: SessionClock | null, moved: Session["moved"]) => void (sessions.has(id) && change(id, { clock: set, moved })), reach,
      switchCheck: (id: string) => ({ problem: world.problem, working: false, background: world.listed, fresh: false, accounts: world.accounts.filter((account) => account !== sessions.get(id)!.account).map((account) => ({ id: account, problem: world.closed.includes(account) ? "no" : null })) }),
      runsCommands: async () => world.commands,
      async switchTo(id: string, body: unknown) {
        const { account: to } = body as { account: string };
        if (world.refuses) throw new Error("not now");
        world.switches.push([id, to]);
        change(id, { switching: { from: sessions.get(id)!.account!, to, phase: "switching", at: new Date(time).toISOString(), reason: null } });
        changes.forEach((listener) => listener());
        return sessions.get(id)!;
      },
      onHostState: subscribe(states), onEnded: subscribe(ends), onSwitching: subscribe(begins), onChange: subscribe(changes) };
    const attention = { onSignal: subscribe(signals), input: (id: string) => change(id, { attention: null }), question(id: string, what: string) {
      if (what !== "left") world.questions.push(what);
      const asks = sessions.get(id)?.attention?.kind === "needs-input";
      if (what === "asks" && !asks) change(id, { attention: { kind: "needs-input", source: "screen", at: new Date(time).toISOString(), message: "" } });
      if (what === "over" && asks) change(id, { attention: null });
    } };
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
        return usage.fails || usage.down.includes(account) ? null : reading(account);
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
    settings, sessions, world, change, add, usage, limit, rows, hook, now, panes, agents, stops,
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
    /** The switch that was asked for last is done: Claude Code is open in the other account, with a new screen. */
    opened(id = "a", phase: "opened" | "failed" = "opened") {
      const { switching } = sessions.get(id)!;
      begins.forEach((listener) => listener(sessions.get(id)!));
      change(id, { account: phase === "opened" ? switching!.to : switching!.from, attention: null, lastOutputAt: null, switching: { ...switching!, phase } });
      if (phase === "failed") this.end(id);
      changes.forEach((listener) => listener());
    },
    /** Something about a session was changed by the person. */
    choose(id: string, atLimit: Partial<Session["atLimit"]>) {
      change(id, { atLimit: { ...sessions.get(id)!.atLimit, ...atLimit } });
      changes.forEach((listener) => listener());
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

export const reasonOf = (clock: SessionClock | null) => [clock?.state, clock?.reason];
