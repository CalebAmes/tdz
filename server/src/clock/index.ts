// The clock: sends a message to a session later, by itself when Claude Code stopped on its session limit
// and that has reset. What it promises is under "The clock" in shared/api.ts; what a screen must show
// before anything is typed is prompt.ts.
import { CLOCK_AFTER_RESET_MS, CLOCK_LATE_MS, CLOCK_MESSAGE, CLOCK_MESSAGE_MAX } from "../../../shared/api.ts";
import type { ClockLimit, ClockReason, Session, SessionClock, UsageReading } from "../../../shared/api.ts";
import { agentIsAsking } from "../../../shared/asking.ts";
import { blockingLimit, namedLimit, nextReset } from "../../../shared/limits.ts";
import type { SettingsStore } from "../db/settings.ts";
import { badInput, notFound, wrongState } from "../errors.ts";
import { cleanName } from "../names.ts";
import type { SessionManager } from "../sessions/manager.ts";
import { isPersonInput, keepsItsVoice } from "../signals/attention.ts";
import type { AttentionService } from "../signals/attention.ts";
import type { UsageService } from "../usage/index.ts";
import { paneConsole, terminalConsole } from "./console.ts";
import type { Console, PanePort } from "./console.ts";
import { holds, readPrompt } from "./prompt.ts";
import type { Prompt } from "./prompt.ts";
import { NOTHING_KEPT } from "./store.ts";
import type { ClockStore, Kept } from "./store.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** How often it is checked what is due. */
const TICK_MS = 5 * SECOND;
/** Nothing was printed for this long: what is on the screen is not about to change. */
const QUIET_MS = 5 * SECOND;
/** Between two messages to sessions of one account. */
const PAUSE_MS = 20 * SECOND;
/** An account is asked again when its reading is older than this. */
const READING_MS = MINUTE;
/** Claude Code gets this long after the reset to continue by itself. */
const ITS_TURN_MS = 3 * MINUTE;
/** A limit that is back this soon after a message went out by itself: the message did not help, and another would not either. */
const AGAIN_MS = 10 * MINUTE;
/** What may pass by itself is tried again; then it is given up. */
const RETRY = { soon: { everyMs: 15 * SECOND, times: 12 }, reading: { everyMs: 2 * MINUTE, times: 3 } };
/** How long the pasted text may take to show up in the input box, and to leave it after Enter. */
const LAND_MS = 3 * SECOND;
const LEAVE_MS = 5 * SECOND;
const LOOK_MS = 100;
/** A session that cannot say that it stopped is looked at once it has been quiet for this long; its account is asked at most this often for that. */
const STOPPED_MS = 10 * SECOND;
const STOPPED_ASK_MS = 10 * MINUTE;
const FURTHEST_MS = 31 * 24 * 60 * MINUTE;
/** Limits reset hours apart; two readings of one reset may differ a little. */
const SAME_RESET_MS = 10 * MINUTE;

export type ClockDeps = {
  store: ClockStore;
  settings: SettingsStore;
  sessions: Pick<SessionManager, "find" | "list" | "setClock" | "reach" | "onHostState" | "onEnded">;
  attention: Pick<AttentionService, "onSignal" | "input">;
  usage: Pick<UsageService, "since" | "get">;
  tmux: PanePort;
  /** Does the session's own hook say when it stops on a limit? Otherwise its screen is looked at. */
  saysLimits: (sessionId: string) => boolean;
  log: (message: string) => void;
  now?: () => number;
  tickMs?: number;
};

export type Clock = ReturnType<typeof createClock>;

const sameReset = (a: string | null, b: string | null) => a !== null && b !== null && Math.abs(Date.parse(a) - Date.parse(b)) < SAME_RESET_MS;
const iso = (at: number) => new Date(at).toISOString();
const afterReset = (resetsAt: string) => iso(Date.parse(resetsAt) + CLOCK_AFTER_RESET_MS);

/** What stands between a message and the session now. "noisy": it printed something a moment ago. */
type Obstacle = Exclude<Prompt["busy"], null> | "typed" | "noisy" | "unclear";

export function createClock(deps: ClockDeps) {
  const { store, settings, sessions, usage, log } = deps;
  const now = deps.now ?? Date.now;
  const all = new Map<string, Kept>();
  /** When one is looked at again, and how often it was: not before its time, and not by other processes. */
  const later = new Map<string, { at: number; tries: number }>();
  /** Counts what happens to a session (typing, a prompt, a change by the person), so that work under way notices. */
  const moves = new Map<string, number>();
  const sentTo = new Map<string, number>();
  let closed = false;

  const keptOf = (id: string) => all.get(id) ?? NOTHING_KEPT;
  const move = (id: string) => void moves.set(id, (moves.get(id) ?? 0) + 1);

  function keep(id: string, change: Partial<Kept>) {
    const kept = { ...keptOf(id), ...change };
    all.set(id, kept);
    later.delete(id);
    sessions.setClock(id, kept.clock);
    try {
      store.save(id, kept);
    } catch (err) {
      log(`session ${id}: could not store its clock: ${(err as Error).message}`);
    }
  }
  function forget(id: string) {
    move(id);
    clearTimeout(quiet.get(id)?.timer);
    for (const map of [all, later, moves, hooked, quiet, asked]) map.delete(id);
    sessions.setClock(id, null);
    store.remove(id);
  }

  // ---- reading ---------------------------------------------------------------------------------
  async function readingOf(session: Session, since: number): Promise<UsageReading | null> {
    if (session.agent !== "claude" || session.account === null || session.fake !== settings.get().fakeAgents) return null;
    return usage.since(session.account, since);
  }

  async function consoleOf(id: string): Promise<Console | null> {
    const reach = sessions.reach(id);
    if (!reach?.tmux) return reach && terminalConsole(reach);
    const pane = keptOf(id).pane ?? (await deps.tmux.paneRef(reach.tmux.known, reach.tmux.clientPid).catch(() => null));
    return pane && paneConsole(deps.tmux, pane);
  }
  async function promptIn(console: Console | null): Promise<Prompt | null> {
    const seen = (await console?.look().catch(() => null)) ?? null;
    return seen && readPrompt(seen);
  }

  async function until(check: () => Promise<boolean>, withinMs: number): Promise<boolean> {
    for (const deadline = Date.now() + withinMs; ; ) {
      if (await check()) return true;
      if (closed || Date.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
    }
  }

  // ---- a session stopped on its limit ------------------------------------------------------------
  const mayContinue = (limit: ClockLimit, spent: string | null) => settings.get().autoContinue && limit.session && limit.resetsAt !== null && !sameReset(spent, limit.resetsAt);

  /** What is shown, and done, about a limit. `waiting`: Claude Code says it will continue by itself. */
  function stopped(id: string, limit: ClockLimit, waiting: boolean) {
    const { sentAt, spent: before } = keptOf(id);
    const again = sentAt !== null && now() - Date.parse(sentAt) < AGAIN_MS;
    const spent = again ? limit.resetsAt : before;
    const auto = mayContinue(limit, spent);
    const clock: SessionClock = { state: "limit", at: limit.resetsAt, message: CLOCK_MESSAGE, auto, limit, reason: null };
    if (waiting) clock.state = "claude";
    else if (auto) Object.assign(clock, { state: "set", at: afterReset(limit.resetsAt!) });
    else if (again) clock.reason = "again";
    keep(id, { clock, spent, seen: limit.resetsAt });
    if (!waiting) lookAgain(id, clock);
    if (waiting && limit.resetsAt === null) later.set(id, { at: now() + ITS_TURN_MS, tries: 0 });
  }

  /** The hook may speak before Claude Code has drawn that it will wait by itself. */
  function lookAgain(id: string, clock: SessionClock) {
    const timer = setTimeout(() => {
      void (async () => {
        const prompt = await promptIn(await consoleOf(id));
        if (closed || prompt?.busy !== "waiting" || keptOf(id).clock !== clock || clock.limit === null) return;
        stopped(id, clock.limit, true);
      })().catch(failed(id));
    }, QUIET_MS);
    timer.unref();
  }

  /** `sure`: its hook said so; otherwise this is what its screen shows, and its account has to confirm it. */
  async function notice(id: string, message: string, sure: boolean) {
    const session = sessions.find(id);
    if (session?.agent !== "claude") return;
    const mark = moves.get(id);
    const named = namedLimit(message);
    const reading = await readingOf(session, now()); // (one from just before would not know yet)
    const limit = reading ? blockingLimit(reading, now(), named, sure) : sure && named !== null ? { name: named, resetsAt: null, session: named === "session" } : null;
    if (limit === null) return; // the service was busy, or the words on the screen are about something else
    const prompt = await promptIn(await consoleOf(id));
    const { clock, seen } = keptOf(id);
    if (closed || moves.get(id) !== mark || (clock?.state === "set" && !clock.auto) || (!sure && sameReset(seen, limit.resetsAt))) return;
    stopped(id, limit, prompt?.busy === "waiting");
  }

  // Without the hook: a turn that ended on an error leaves a quiet session of which nobody said anything.
  const hooked = new Map<string, boolean>();
  const quiet = new Map<string, { output: string | null; timer: NodeJS.Timeout }>();
  const asked = new Map<string, number>();
  function watchScreen(session: Session) {
    const { id, agent, lastOutputAt: output } = session;
    if (agent !== "claude" || closed) return;
    if (!hooked.has(id)) hooked.set(id, deps.saysLimits(id));
    if (hooked.get(id) || quiet.get(id)?.output === output) return;
    clearTimeout(quiet.get(id)?.timer);
    const timer = setTimeout(() => void lookForLimit(id).catch(failed(id)), STOPPED_MS);
    timer.unref();
    quiet.set(id, { output, timer });
  }
  async function lookForLimit(id: string) {
    const idle = () => {
      const session = sessions.find(id);
      return !closed && session?.status === "running" && session.attention === null && session.clock === null;
    };
    const seen = keptOf(id).seen;
    if (!idle() || (seen !== null && Date.parse(seen) > now()) || now() - (asked.get(id) ?? -Infinity) < STOPPED_ASK_MS) return;
    const prompt = await promptIn(await consoleOf(id));
    if (!prompt?.limit || !idle()) return;
    asked.set(id, now());
    await notice(id, prompt.limit, false);
  }

  // ---- when its time has come --------------------------------------------------------------------
  const unsent = (id: string, clock: SessionClock, reason: ClockReason, limit = clock.limit) => keep(id, { clock: { ...clock, state: "unsent", reason, limit } });

  /** Not now, but perhaps soon. */
  function hold(id: string, clock: SessionClock, reason: ClockReason) {
    const { everyMs, times } = reason === "limit" || reason === "unread" ? RETRY.reading : RETRY.soon;
    const tries = (later.get(id)?.tries ?? 0) + 1;
    if (tries > times) unsent(id, clock, reason);
    else later.set(id, { at: now() + everyMs, tries });
  }

  /** Claude Code said it would continue by itself: did it? */
  async function followWait(id: string, clock: SessionClock, still: () => boolean) {
    const prompt = await promptIn(await consoleOf(id));
    if (!still()) return;
    const overdue = clock.at === null ? 0 : now() - Date.parse(clock.at);
    if (prompt?.busy === "waiting" || (prompt === null && overdue < CLOCK_LATE_MS)) {
      if (overdue > CLOCK_LATE_MS) unsent(id, clock, "unclear");
      else later.set(id, { at: now() + MINUTE, tries: 0 });
    } else if (overdue > 0 && clock.auto) {
      keep(id, { clock: { ...clock, state: "set", at: afterReset(clock.at!) } });
    } else if (overdue < 0) {
      keep(id, { clock: { ...clock, state: "limit", auto: false }, spent: clock.at }); // the person called the wait off
    } else keep(id, { clock: null });
  }

  async function obstacle(id: string, console: Console | null, clock: SessionClock): Promise<Obstacle | null> {
    const seen = (await console?.look().catch(() => null)) ?? null;
    const prompt = seen && readPrompt(seen);
    if (!prompt) return seen && agentIsAsking(seen) ? "asking" : "unclear";
    if (prompt.busy !== null) return prompt.busy;
    if (prompt.typed !== "") return "typed";
    // the session went on without TDZ hearing of it, or this is not the limit's message as we know it
    if (clock.auto && prompt.limit === null) return "unclear";
    const output = sessions.find(id)?.lastOutputAt ?? null;
    return output !== null && now() - Date.parse(output) < QUIET_MS ? "noisy" : null;
  }

  async function send(id: string, clock: SessionClock, still: () => boolean) {
    const session = sessions.find(id);
    if (!session) return forget(id);
    if (!later.has(id) && now() - Date.parse(clock.at!) > CLOCK_LATE_MS) return unsent(id, clock, "missed");
    if (session.attention?.kind === "needs-input") return unsent(id, clock, "asking");

    const resetsAt = clock.limit?.resetsAt ?? null;
    const reading = await readingOf(session, Math.max(now() - READING_MS, resetsAt === null ? 0 : Date.parse(resetsAt)));
    if (!still()) return;
    if (reading === null && clock.limit !== null) return hold(id, clock, "unread");
    const limit = reading && blockingLimit(reading, now(), clock.limit?.name.toLowerCase());
    if (limit) {
      if (clock.limit === null) return unsent(id, clock, "limit", limit);
      if (limit.resetsAt === null || sameReset(limit.resetsAt, resetsAt)) return hold(id, clock, "limit");
      if (clock.auto && !limit.session) return stopped(id, limit, false);
      return keep(id, { clock: { ...clock, at: afterReset(limit.resetsAt), limit } });
    }

    const console = await consoleOf(id);
    const problem = await obstacle(id, console, clock);
    if (!still()) return;
    if (problem === "asking" || problem === "typed") return unsent(id, clock, problem);
    if (problem === "working" && clock.auto) return keep(id, { clock: null });
    if (problem === "waiting") {
      keep(id, { clock: { ...clock, state: "claude", at: resetsAt, auto: true } });
      return void later.set(id, { at: now() + MINUTE, tries: 0 });
    }
    if (problem !== null || console === null) return hold(id, clock, problem === "working" || problem === "noisy" ? "working" : "unclear");
    await type(id, clock, console, session, still);
  }

  /** Pastes the message, and presses Enter once the input box holds it and nothing else. Never twice, whatever happens in between. */
  async function type(id: string, clock: SessionClock, console: Console, session: Session, still: () => boolean) {
    const { message } = clock;
    const isThere = async () => {
      const prompt = await promptIn(console);
      return prompt !== null && prompt.busy === null && holds(prompt, message);
    };
    try {
      await console.paste(message);
      const landed = await until(async () => !still() || (await isThere()), LAND_MS);
      if (!still()) return; // somebody is typing: what is in the box is theirs now
      if (!landed || sessions.find(id)?.attention?.kind === "needs-input") return unsent(id, clock, "unconfirmed");
      keep(id, { clock: null, ...(clock.auto ? { spent: clock.limit?.resetsAt ?? null, sentAt: iso(now()) } : {}) });
      if (session.account !== null) sentTo.set(session.account, now());
      await console.enter();
      deps.attention.input(id, Buffer.from(message));
      const mark = moves.get(id);
      const left = await until(async () => !(await isThere()), LEAVE_MS);
      if (!left && !closed && moves.get(id) === mark && keptOf(id).clock === null) unsent(id, clock, "unconfirmed");
    } catch (err) {
      log(`session ${id}: a message could not be typed: ${(err as Error).message}`);
      if (!closed && all.has(id)) unsent(id, clock, "unconfirmed");
    }
  }

  function nextDue(): string | undefined {
    const time = (id: string, { state, at }: SessionClock) => later.get(id)?.at ?? (at === null ? 0 : Date.parse(at) + (state === "claude" ? ITS_TURN_MS : 0));
    const due = [...all].flatMap(([id, { clock }]) => {
      if (clock === null || (clock.state !== "set" && clock.state !== "claude")) return [];
      const at = time(id, clock);
      const account = sessions.find(id)?.account ?? null;
      const pausing = clock.state === "set" && account !== null && Math.abs(now() - (sentTo.get(account) ?? -Infinity)) < PAUSE_MS;
      return at <= now() && !pausing ? [{ id, at }] : [];
    });
    return due.sort((a, b) => a.at - b.at)[0]?.id;
  }

  const failed = (id: string) => (err: unknown) => log(`session ${id}: its clock failed: ${(err as Error).message}`);
  let checking: Promise<void> | null = null;
  /** Attends to what is due, one after the other. */
  function check(): Promise<void> {
    checking ??= (async () => {
      for (let id = nextDue(); id !== undefined && !closed; id = nextDue()) {
        const clock = keptOf(id).clock!;
        const mark = moves.get(id);
        const still = () => !closed && moves.get(id) === mark && keptOf(id).clock === clock;
        try {
          await (clock.state === "claude" ? followWait : send)(id, clock, still);
        } catch (err) {
          failed(id)(err);
          if (still()) hold(id, clock, "unclear");
        }
      }
    })().finally(() => {
      checking = null;
    });
    return checking;
  }

  // ---- what the rest of the server says ----------------------------------------------------------
  for (const [id, kept] of store.all()) {
    const session = sessions.find(id);
    if (!session || (session.status !== "running" && session.status !== "starting" && !keepsItsVoice(session, "detached"))) {
      store.remove(id);
      continue;
    }
    all.set(id, kept);
    sessions.setClock(id, kept.clock);
  }
  sessions.list().filter(({ status }) => status === "running").forEach(watchScreen);

  /** The switch was turned: what stands follows it. */
  function onSettings() {
    for (const [id, { clock, spent }] of all) {
      if (!clock?.limit || clock.state === "unsent" || (clock.state === "set" && !clock.auto)) continue;
      const auto = mayContinue(clock.limit, spent) && Date.parse(clock.limit.resetsAt!) > now();
      if (auto === clock.auto) continue;
      if (clock.state === "claude") keep(id, { clock: { ...clock, auto } });
      else keep(id, { clock: { ...clock, auto, state: auto ? "set" : "limit", at: auto ? afterReset(clock.limit.resetsAt!) : clock.limit.resetsAt } });
    }
  }

  const unsubscribe = [
    settings.onChange(onSettings),
    sessions.onHostState(watchScreen),
    sessions.onEnded((session, why) => {
      if (!keepsItsVoice(session, why)) forget(session.id);
    }),
    deps.attention.onSignal((id, kind, message) => {
      if (kind === "limit") void notice(id, message, true).catch(failed(id));
      if (kind !== "clear") return;
      // A prompt was sent, here or elsewhere, or Claude Code went on by itself.
      move(id);
      if (keptOf(id).clock) keep(id, { clock: null });
    }),
  ];
  const ticker = setInterval(() => void check(), deps.tickMs ?? TICK_MS);
  ticker.unref();

  // ---- what the person says ----------------------------------------------------------------------
  function parseMessage(value: unknown): string {
    if (value === undefined) return CLOCK_MESSAGE;
    const message = typeof value === "string" ? cleanName(value.replace(/\s+/g, " ")) : "";
    if (message === "") throw badInput("the message is empty");
    if (message.length > CLOCK_MESSAGE_MAX) throw badInput(`the message is longer than ${CLOCK_MESSAGE_MAX} characters`);
    if (!/^[\p{L}\p{N}]/u.test(message)) throw badInput("the message must begin with a letter or a digit: other characters can mean something to the agent");
    return message;
  }

  function parseTime(body: Record<string, unknown>, session: Session): { at: number; limit: ClockLimit | null } {
    if ([body.at, body.afterMs, body.atReset].filter((value) => value !== undefined).length !== 1) throw badInput("give one of at, afterMs and atReset");
    if (body.atReset !== undefined) {
      const known = session.clock?.limit ?? null;
      const { fake, accounts } = usage.get();
      const limit = known?.resetsAt && Date.parse(known.resetsAt) > now() ? known : nextReset(fake === session.fake ? (accounts.find(({ id }) => id === session.account)?.reading ?? null) : null, now());
      if (body.atReset !== true || limit?.resetsAt == null) throw badInput("it is not known when its limit resets");
      return { at: Date.parse(limit.resetsAt) + CLOCK_AFTER_RESET_MS, limit };
    }
    const at = typeof body.afterMs === "number" ? now() + body.afterMs : typeof body.at === "string" ? Date.parse(body.at) : NaN;
    if (!(at >= now() - MINUTE && at <= now() + FURTHEST_MS)) throw badInput("the time must be within the next 31 days");
    return { at, limit: null };
  }

  function must(id: string): Session {
    const session = sessions.find(id);
    if (!session) throw notFound("session");
    return session;
  }

  return {
    async set(id: string, body: unknown): Promise<Session> {
      const session = must(id);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
      const message = parseMessage((body as Record<string, unknown>).message);
      const { at, limit } = parseTime(body as Record<string, unknown>, session);
      const reach = sessions.reach(id);
      if (!reach || session.signIn) throw wrongState("no agent is running there");
      const attached = reach.tmux?.clientPid ?? null;
      const pane = attached === null ? null : await deps.tmux.paneRef(null, attached).catch(() => null);
      const seen = session.agent === "claude" ? true : await promptIn(reach.tmux === null ? terminalConsole(reach) : pane && paneConsole(deps.tmux, pane));
      if (!seen) throw wrongState("TDZ cannot tell Claude Code's prompt there, so it could not send anything safely");
      must(id);
      move(id);
      keep(id, { clock: { state: "set", at: iso(at), message, auto: false, limit, reason: null }, pane });
      void check();
      return must(id);
    },

    cancel(id: string): Session {
      const { limit } = must(id).clock ?? {};
      move(id);
      if (keptOf(id).clock) keep(id, { clock: null, ...(limit ? { spent: limit.resetsAt } : {}) });
      return must(id);
    },

    /** Bytes a browser terminal sends to the session. To be told before the attention is, which forgets by them what was asked. */
    input(id: string, chunk: Uint8Array) {
      const { clock } = keptOf(id);
      if (!clock || !isPersonInput(chunk) || sessions.find(id)?.attention?.kind === "needs-input") return; // (an answer to a question, the limit's menu among them, is not a message)
      if (clock.state === "limit") return;
      move(id);
      if (clock.state !== "claude") return keep(id, { clock: null });
      // Claude Code's own wait goes on until something is sent, or Esc calls it off: its screen will say.
      keep(id, { clock: { ...clock, auto: false } });
      later.set(id, { at: now() + STOPPED_MS, tries: 0 });
    },

    check,

    close() {
      closed = true;
      clearInterval(ticker);
      for (const { timer } of quiet.values()) clearTimeout(timer);
      unsubscribe.forEach((stop) => stop());
    },
  };
}
