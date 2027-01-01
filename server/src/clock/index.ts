// The clock: sends a message to a session later, by itself when Claude Code stopped on its session limit
// and that has reset. What it promises is under "The clock" in shared/api.ts. It only says when: that a session
// stopped is told by notice.ts, and whether its prompt is free, and the typing, is messenger.ts.
import { CLOCK_AFTER_RESET_MS, CLOCK_LATE_MS, CLOCK_MESSAGE, CLOCK_MESSAGE_MAX } from "../../../shared/api.ts";
import type { ClockLimit, ClockReason, Session, SessionClock } from "../../../shared/api.ts";
import { blockingLimit, nextReset } from "../../../shared/limits.ts";
import type { SettingsStore } from "../db/settings.ts";
import { badInput, notFound, wrongState } from "../errors.ts";
import { cleanName } from "../names.ts";
import type { SessionManager } from "../sessions/manager.ts";
import { isPersonInput, keepsItsVoice } from "../signals/attention.ts";
import type { AttentionService } from "../signals/attention.ts";
import type { UsageService } from "../usage/index.ts";
import { isMoving } from "./messenger.ts";
import type { Messenger } from "./messenger.ts";
import { sameReset } from "./notice.ts";
import type { LimitStop, LimitWatch } from "./notice.ts";
import { NOTHING_KEPT } from "./store.ts";
import type { ClockStore, Kept } from "./store.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** How often it is checked what is due. */
const TICK_MS = 5 * SECOND;
/** See lookAgain. */
const DRAWN_MS = 5 * SECOND;
/** Between two messages to sessions of one account. */
const PAUSE_MS = 20 * SECOND;
/** An account is asked again when its reading is older than this. */
const READING_MS = MINUTE;
/** Claude Code gets this long after the reset to continue by itself. */
const ITS_TURN_MS = 3 * MINUTE;
/** A limit that is back this soon after a message went out by itself: the message did not help, and another would not either. */
const AGAIN_MS = 10 * MINUTE;
/** What may pass by itself is tried again after each of these; then it is given up. For a limit that is two minutes, later more, half an hour in all. */
const RETRY_SOON = Array.from({ length: 12 }, () => 15 * SECOND);
const RETRY_LIMIT = [2, 2, 4, 8, 14].map((minutes) => minutes * MINUTE);
/** After Esc, when to look whether Claude Code's own wait is over. */
const CALLED_OFF_MS = 10 * SECOND;
const FURTHEST_MS = 31 * 24 * 60 * MINUTE;

export type ClockDeps = {
  store: ClockStore;
  settings: SettingsStore;
  sessions: Pick<SessionManager, "find" | "setClock" | "reach" | "onChange" | "onEnded">;
  attention: Pick<AttentionService, "onSignal">;
  usage: Pick<UsageService, "get">;
  limits: Pick<LimitWatch, "onStopped" | "onGone" | "readingOf" | "touched">;
  messenger: Messenger;
  log: (message: string) => void;
  now?: () => number;
  tickMs?: number;
};

export type Clock = ReturnType<typeof createClock>;

const iso = (at: number) => new Date(at).toISOString();
const afterReset = (resetsAt: string) => iso(Date.parse(resetsAt) + CLOCK_AFTER_RESET_MS);

export function createClock(deps: ClockDeps) {
  const { store, settings, sessions, limits, messenger, log } = deps;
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
    const kept = { ...keptOf(id), account: sessions.find(id)?.account ?? null, ...change };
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
    messenger.forget(id);
    for (const map of [all, later, moves]) map.delete(id);
    sessions.setClock(id, null);
    store.remove(id);
  }

  // ---- a session stopped on its limit ------------------------------------------------------------
  const mayContinue = (limit: ClockLimit, spent: string | null) => settings.get().autoContinue && limit.session && limit.resetsAt !== null && !sameReset(spent, limit.resetsAt);

  function onStopped({ sessionId: id, limit, waiting, hook }: LimitStop) {
    const { clock, seen } = keptOf(id);
    if ((clock?.state === "set" && !clock.auto) || (!hook && sameReset(seen, limit.resetsAt))) return;
    stopped(id, limit, waiting);
  }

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
        const prompt = await messenger.prompt(id);
        if (closed || prompt?.busy !== "waiting" || keptOf(id).clock !== clock || clock.limit === null) return;
        stopped(id, clock.limit, true);
      })().catch(failed(id));
    }, DRAWN_MS);
    timer.unref();
  }

  /** What was known is about the account it ran in. In another one only a message the person set for a time of day still means something. */
  function onMoved(id: string, { clock, pane }: Kept) {
    move(id);
    const stays = clock?.state === "set" && !clock.auto && clock.limit === null;
    keep(id, { ...NOTHING_KEPT, account: sessions.find(id)?.account ?? null, clock: stays ? clock : null, pane });
  }
  function followMoves() {
    for (const [id, kept] of all) {
      const session = sessions.find(id);
      if (session && session.account !== kept.account && !isMoving(session)) onMoved(id, kept);
    }
  }

  // ---- when its time has come --------------------------------------------------------------------
  const unsent = (id: string, clock: SessionClock, reason: ClockReason, limit = clock.limit) => keep(id, { clock: { ...clock, state: "unsent", reason, limit } });

  /** Not now, but perhaps soon. */
  function hold(id: string, clock: SessionClock, reason: ClockReason) {
    const waits = reason === "limit" || reason === "unread" ? RETRY_LIMIT : RETRY_SOON;
    const tries = later.get(id)?.tries ?? 0;
    if (tries >= waits.length) unsent(id, clock, reason);
    else later.set(id, { at: now() + waits[tries]!, tries: tries + 1 });
  }

  /** Claude Code said it would continue by itself: did it? */
  async function followWait(id: string, clock: SessionClock, still: () => boolean) {
    const prompt = await messenger.prompt(id, keptOf(id).pane);
    if (!still()) return;
    const overdue = clock.at === null ? 0 : now() - Date.parse(clock.at);
    const cannotTell = prompt === null || prompt.busy === "unclear" || (overdue < ITS_TURN_MS && prompt.mayHideWait);
    if (prompt?.busy === "waiting" || (cannotTell && overdue < CLOCK_LATE_MS)) {
      if (overdue > CLOCK_LATE_MS) unsent(id, clock, "unclear");
      else later.set(id, { at: now() + MINUTE, tries: 0 });
    } else if (overdue > 0 && clock.auto) {
      keep(id, { clock: { ...clock, state: "set", at: afterReset(clock.at!) } });
    } else if (overdue < 0) {
      keep(id, { clock: { ...clock, state: "limit", auto: false }, spent: clock.at }); // the person called the wait off
    } else keep(id, { clock: null });
  }

  async function send(id: string, clock: SessionClock, still: () => boolean) {
    const session = sessions.find(id);
    if (!session) return forget(id);
    // (also between two tries: the computer may have slept through the next one)
    if (now() - (later.get(id)?.at ?? Date.parse(clock.at!)) > CLOCK_LATE_MS) return unsent(id, clock, "missed");

    const resetsAt = clock.limit?.resetsAt ?? null;
    const reading = await limits.readingOf(session, Math.max(now() - READING_MS, resetsAt === null ? 0 : Date.parse(resetsAt)));
    if (!still()) return;
    if (reading === null && clock.limit !== null) return hold(id, clock, "unread");
    const limit = reading && blockingLimit(reading, now(), clock.limit?.name.toLowerCase());
    if (limit) {
      if (clock.limit === null) return unsent(id, clock, "limit", limit);
      if (limit.resetsAt === null || sameReset(limit.resetsAt, resetsAt)) return hold(id, clock, "limit");
      if (clock.auto && !limit.session) return stopped(id, limit, false);
      return keep(id, { clock: { ...clock, at: afterReset(limit.resetsAt), limit } });
    }

    // (as long as it is tried again when the box is unclear: a wait that is hidden delays the message, and does not stop it)
    const waitIsOver = now() - Date.parse(resetsAt ?? clock.at!) >= ITS_TURN_MS;
    let entered: number | undefined | null = null;
    const entering = () => {
      entered = moves.get(id);
      keep(id, { clock: null, ...(clock.auto ? { spent: resetsAt, sentAt: iso(now()) } : {}) });
      if (session.account !== null) sentTo.set(session.account, now());
    };
    const sent = await messenger.send(id, clock.message, { pane: keptOf(id).pane, afterLimit: clock.auto, waitIsOver, still, entering }).catch((err: unknown) => {
      log(`session ${id}: a message could not be typed: ${(err as Error).message}`);
      return "unconfirmed" as const;
    });
    // After the Enter: has anything been heard of the session since (that the prompt was sent, first of all)? Then that stands.
    if (closed || (entered === null ? !still() : moves.get(id) !== entered || !all.has(id) || keptOf(id).clock !== null)) return;
    switch (sent) {
      case "sent":
      case "dropped":
      case "switching":
        return;
      case "asking":
      case "typed":
      case "unconfirmed":
        return unsent(id, clock, sent);
      case "asked":
        return unsent(id, clock, "asking");
      case "waiting":
        keep(id, { clock: { ...clock, state: "claude", at: resetsAt, auto: true } });
        return void later.set(id, { at: now() + MINUTE, tries: 0 });
      case "working":
        return clock.auto ? keep(id, { clock: null }) : hold(id, clock, "working");
      case "noisy":
        return hold(id, clock, "working");
      case "unclear":
        return hold(id, clock, "unclear");
    }
  }

  function nextDue(): string | undefined {
    const time = (id: string, { state, at }: SessionClock) => later.get(id)?.at ?? (at === null ? 0 : Date.parse(at) + (state === "claude" ? ITS_TURN_MS : 0));
    const due = [...all].flatMap(([id, { clock }]) => {
      if (clock === null || (clock.state !== "set" && clock.state !== "claude")) return [];
      const at = time(id, clock);
      const session = sessions.find(id);
      if (session && isMoving(session)) return [];
      const account = session?.account ?? null;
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
      followMoves();
      for (let id = nextDue(); id !== undefined && !closed; id = nextDue()) {
        const clock = keptOf(id).clock!;
        const mark = moves.get(id);
        const still = () => {
          const session = sessions.find(id);
          return !closed && moves.get(id) === mark && keptOf(id).clock === clock && !(session && isMoving(session));
        };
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
    sessions.onChange(followMoves),
    limits.onStopped(onStopped),
    limits.onGone((id) => {
      if (keptOf(id).clock?.state === "limit") keep(id, { clock: null });
    }),
    sessions.onEnded((session, why) => {
      if (!keepsItsVoice(session, why)) forget(session.id);
    }),
    deps.attention.onSignal((id, kind) => {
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
      const { fake, accounts } = deps.usage.get();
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
      const pane = await messenger.shownPane(id);
      const seen = session.agent === "claude" || ((reach.tmux?.clientPid ?? null) === null || pane !== null ? await messenger.prompt(id, pane) : null);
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
      if (!isPersonInput(chunk)) return;
      limits.touched(id);
      const { clock } = keptOf(id);
      if (!clock || sessions.find(id)?.attention?.kind === "needs-input") return; // (an answer to a question, the limit's menu among them, is not a message)
      if (clock.state === "limit") return;
      move(id);
      if (clock.state !== "claude") return keep(id, { clock: null });
      // Claude Code's own wait goes on until something is sent, or Esc calls it off: its screen will say.
      keep(id, { clock: { ...clock, auto: false } });
      later.set(id, { at: now() + CALLED_OFF_MS, tries: 0 });
    },

    check,

    close() {
      closed = true;
      clearInterval(ticker);
      unsubscribe.forEach((stop) => stop());
    },
  };
}
