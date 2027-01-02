// The clock: sends a message to a session later, by itself when Claude Code stopped on its session limit
// and that has reset, or once it was moved to another account because of that. What it promises is under "The clock" in
// shared/api.ts. It only says when: that a session stopped is told by notice.ts, whether its prompt is free, and the typing, is
// messenger.ts, which account has room is room.ts, and the moving is the switch a person can make as well.
import { CLOCK_AFTER_RESET_MS, CLOCK_LATE_MS, CLOCK_MESSAGE, CLOCK_MESSAGE_MAX } from "../../../shared/api.ts";
import type { ClockLimit, ClockReason, Session, SessionClock } from "../../../shared/api.ts";
import { atLimitNow, blockingLimit, nextReset, stopsAll } from "../../../shared/limits.ts";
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
import { chooseAccount, roomAt } from "./room.ts";
import type { Candidate } from "./room.ts";
import { NOTHING_KEPT } from "./store.ts";
import type { ClockStore, Kept, KeptClock } from "./store.ts";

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
/** Before a move: how often, and how many times, its screen is looked at again. The hook speaks before Claude Code has drawn that it stopped. */
const STAND_MS = 2 * SECOND;
const STAND_TRIES = 8;
/** After a move: how often, and for how long, the input box is looked for. A question is the person's to answer meanwhile. */
const MOVED_MS = 4 * SECOND;
const MOVED_TRIES = 150;
/** Claude Code needs a while to start. No input box after this long: something else is there. */
const STARTED_MS = 20 * SECOND;
const ASKS = "Needs you before it goes on";
/** So many moves are remembered per session. */
const LEFT_MAX = 8;
const FURTHEST_MS = 31 * 24 * 60 * MINUTE;

export type ClockDeps = {
  store: ClockStore;
  settings: SettingsStore;
  sessions: Pick<SessionManager, "find" | "setClock" | "reach" | "onChange" | "onEnded" | "switchCheck" | "switchTo" | "runsCommands">;
  attention: Pick<AttentionService, "onSignal" | "question">;
  usage: Pick<UsageService, "get">;
  limits: Pick<LimitWatch, "onStopped" | "onGone" | "readingOf" | "touched">;
  messenger: Messenger;
  log: (message: string) => void;
  now?: () => number;
  tickMs?: number;
  /** STAND_MS and MOVED_MS; tests shorten them. */
  standMs?: number;
  movedMs?: number;
};

export type Clock = ReturnType<typeof createClock>;

const iso = (at: number) => new Date(at).toISOString();
const afterReset = (resetsAt: string) => iso(Date.parse(resetsAt) + CLOCK_AFTER_RESET_MS);
const timeOf = (at: string | null | undefined) => (at == null ? -Infinity : Date.parse(at));
/** The message that follows a move: the only one that goes out by itself and is not about a limit. */
const followsMove = (clock: KeptClock | null) => clock !== null && clock.auto && clock.limit === null;
const byHand = (clock: KeptClock | null) => clock?.state === "set" && !clock.auto;

export function createClock(deps: ClockDeps) {
  const { store, settings, sessions, limits, messenger, log } = deps;
  const now = deps.now ?? Date.now;
  const all = new Map<string, Kept>();
  const retryMoved = Array.from({ length: MOVED_TRIES }, () => deps.movedMs ?? MOVED_MS);
  /** When one is looked at again, and how often it was: not before its time, and not by other processes. */
  const later = new Map<string, { at: number; tries: number }>();
  /** The same for looking for another account (Kept.look). */
  const laterLook = new Map<string, { at: number; stands: number; reads: number }>();
  /** Being moved by the call that is running now. */
  const starting = new Set<string>();
  /** What held for each session when that was last looked at. */
  const held = new Map<string, ReturnType<typeof atLimitNow>>();
  /** Counts what happens to a session (typing, a prompt, a change by the person), so that work under way notices. */
  const moves = new Map<string, number>();
  const sentTo = new Map<string, number>();
  let closed = false;

  const keptOf = (id: string) => all.get(id) ?? NOTHING_KEPT;
  const move = (id: string) => void moves.set(id, (moves.get(id) ?? 0) + 1);

  /** As the app sees it: a session that is to be moved goes on then, if that is not now. */
  function shown({ clock, look, stays }: Kept): SessionClock | null {
    if (clock === null) return null;
    return look !== null && Date.parse(look) > now() ? { ...clock, state: "set", at: look, auto: true, stays: false } : { ...clock, stays };
  }

  function keep(id: string, change: Partial<Kept>) {
    const before = keptOf(id);
    const session = sessions.find(id);
    const kept = { ...before, account: session?.account ?? null, ...change };
    if (!kept.clock?.limit || kept.clock.state === "unsent" || byHand(kept.clock)) Object.assign(kept, { look: null, stays: false });
    all.set(id, kept);
    later.delete(id);
    if (kept.look !== before.look) laterLook.delete(id);
    if (session && !held.has(id)) held.set(id, atLimitNow(settings.get(), session));
    sessions.setClock(id, shown(kept), kept.moved);
    if (followsMove(before.clock) && !(followsMove(kept.clock) && kept.clock?.state === "set")) deps.attention.question(id, "left");
    try {
      store.save(id, kept);
    } catch (err) {
      log(`session ${id}: could not store its clock: ${(err as Error).message}`);
    }
  }
  function forget(id: string) {
    move(id);
    messenger.forget(id);
    const left = stillLeft(id);
    for (const map of [all, later, laterLook, moves, held]) map.delete(id);
    // (it can be opened again in the account it came from, and would be moved by the same reset a second time)
    if (left.length > 0 && sessions.find(id)) return keep(id, { left });
    sessions.setClock(id, null, null);
    store.remove(id);
  }
  const stillLeft = (id: string) => keptOf(id).left.filter(({ resetsAt }) => Date.parse(resetsAt) > now());

  // ---- a session stopped on its limit ------------------------------------------------------------
  /** What holds for this session: its own choice, else the setting. */
  const holdsFor = (id: string) => {
    const session = sessions.find(id);
    return session ? atLimitNow(settings.get(), session) : { autoSwitch: false, autoContinue: false };
  };
  const mayContinue = (id: string, limit: ClockLimit, spent: string | null) => holdsFor(id).autoContinue && limit.session && limit.resetsAt !== null && !sameReset(spent, limit.resetsAt);

  function onStopped({ sessionId: id, limit, waiting, hook }: LimitStop) {
    const { clock, seen } = keptOf(id);
    if (byHand(clock) || (!hook && sameReset(seen, limit.resetsAt))) return;
    stopped(id, limit, waiting);
    planMove(id, limit);
  }

  /** What is shown, and done, about a limit. `waiting`: Claude Code says it will continue by itself. */
  function stopped(id: string, limit: ClockLimit, waiting: boolean) {
    const { sentAt, spent: before } = keptOf(id);
    const again = sentAt !== null && now() - Date.parse(sentAt) < AGAIN_MS;
    const spent = again ? limit.resetsAt : before;
    const auto = mayContinue(id, limit, spent);
    const clock: KeptClock = { state: "limit", at: limit.resetsAt, message: CLOCK_MESSAGE, auto, limit, reason: null };
    if (waiting) clock.state = "claude";
    else if (auto) Object.assign(clock, { state: "set", at: afterReset(limit.resetsAt!) });
    else if (again) clock.reason = "again";
    keep(id, { clock, spent, seen: limit.resetsAt });
    if (!waiting) lookAgain(id, clock);
    if (waiting && limit.resetsAt === null) later.set(id, { at: now() + ITS_TURN_MS, tries: 0 });
  }

  /** The hook may speak before Claude Code has drawn that it will wait by itself. */
  function lookAgain(id: string, clock: KeptClock) {
    const timer = setTimeout(() => {
      void (async () => {
        const prompt = await messenger.prompt(id);
        if (closed || prompt?.busy !== "waiting" || keptOf(id).clock !== clock || clock.limit === null) return;
        stopped(id, clock.limit, true);
      })().catch(failed(id));
    }, DRAWN_MS);
    timer.unref();
  }

  // ---- to another account, by itself ---------------------------------------------------------------
  /** When to look for an account it can go on in; null: not at all. */
  function firstLook(id: string, { name, resetsAt }: ClockLimit): string | null {
    const account = sessions.find(id)?.account ?? null;
    const { left, moved, wentOnAt, refused } = keptOf(id);
    if (!holdsFor(id).autoSwitch || account === null || resetsAt === null || !stopsAll({ name }) || Date.parse(resetsAt) <= now()) return null;
    if (sameReset(refused, resetsAt) || left.some((one) => one.account === account && sameReset(one.resetsAt, resetsAt))) return null;
    if (now() - Math.max(timeOf(moved?.at), timeOf(wentOnAt)) >= AGAIN_MS) return iso(now());
    // The account it was moved to stopped it right away: nothing more until one of them has reset.
    const first = Math.min(...stillLeft(id).map((one) => Date.parse(one.resetsAt)));
    return first < Date.parse(resetsAt) ? afterReset(iso(first)) : null;
  }
  function planMove(id: string, limit: ClockLimit) {
    move(id);
    keep(id, { look: firstLook(id, limit), stays: false });
    void check();
  }

  /** "work": moving it would end something, or that cannot be ruled out. "no": not a session that only stopped on its limit, as far as one can see. */
  async function standsFree(id: string): Promise<"yes" | "work" | "no"> {
    const stand = await messenger.stand(id);
    if (stand === null || (stand.state !== "free" && stand.state !== "menu")) return "no";
    if (stand.background === "some" || stand.background === "unclear") return "work";
    // Its screen does not say: what it listed when its last turn ended does. Agents are no work any more: they run on the same account.
    if (stand.background === "hidden" && sessions.switchCheck(id).background?.some((task) => !/^subagent\b/.test(task))) return "work";
    return (await sessions.runsCommands(id)) === false ? "yes" : "work";
  }

  /** Looks for an account with room, and moves the session there. */
  async function tryMove(id: string, look: string) {
    const session = sessions.find(id);
    const limit = keptOf(id).clock?.limit;
    const due = laterLook.get(id)?.at ?? Date.parse(look);
    const end = (stays = false) => keep(id, { look: null, stays });
    if (!session || session.account === null || !limit?.resetsAt) return end();
    if (Date.parse(limit.resetsAt) <= now() || now() - due > CLOCK_LATE_MS) return end();
    const mark = moves.get(id);
    const still = () => {
      const current = sessions.find(id);
      return !closed && moves.get(id) === mark && keptOf(id).look === look && current !== null && !isMoving(current);
    };
    const { stands, reads } = laterLook.get(id) ?? { stands: 0, reads: 0 };
    const standAgain = (why: "work" | "no") => {
      if (stands >= STAND_TRIES) return end(why === "work");
      const ms = deps.standMs ?? STAND_MS;
      laterLook.set(id, { at: now() + ms, stands: stands + 1, reads });
      setTimeout(() => void check(), ms).unref();
    };

    const { problem, accounts } = sessions.switchCheck(id);
    const open = problem === null ? accounts.filter((account) => account.problem === null) : [];
    if (open.length === 0) return end();
    const before = await standsFree(id);
    if (!still()) return;
    if (before !== "yes") return standAgain(before);

    const since = now();
    const candidates: Candidate[] = [];
    for (const account of open) {
      candidates.push({ id: account.id, reading: await limits.readingOf({ ...session, account: account.id }, since) });
      if (!still()) return;
    }
    const to = chooseAccount(candidates);
    if (to === null) {
      const at = roomAt(candidates);
      // (to be tried again: an account that did not answer, and one that should have reset by now)
      const failed = candidates.some(({ id, reading }) => reading === null && deps.usage.get().accounts.some((account) => account.id === id && account.problem?.kind === "failed"));
      if (at > now() && at < Date.parse(limit.resetsAt)) return keep(id, { look: afterReset(iso(at)) });
      const wait = at <= now() || failed ? RETRY_LIMIT[reads] : undefined;
      return wait === undefined ? end() : void laterLook.set(id, { at: now() + wait, stands: 0, reads: reads + 1 });
    }
    const after = await standsFree(id);
    if (!still()) return;
    if (after !== "yes") return standAgain(after);

    const from = session.account;
    const { left } = keptOf(id);
    starting.add(id);
    keep(id, { look: null, moving: { from, to, at: iso(now()) }, left: [...left, { account: from, resetsAt: limit.resetsAt }].slice(-LEFT_MAX) });
    try {
      await sessions.switchTo(id, { account: to, when: "now" });
    } catch (err) {
      log(`session ${id}: could not be moved to another account: ${(err as Error).message}`);
      if (keptOf(id).moving) keep(id, { moving: null, left });
    } finally {
      starting.delete(id);
    }
    followMoves();
  }

  /** It is there. What was known was about the other account, except what it has used up. */
  function onArrived(id: string, { left, moving }: Kept) {
    move(id);
    const at = iso(now());
    const goesOn = holdsFor(id).autoSwitch && { clock: { state: "set", at, message: CLOCK_MESSAGE, auto: true, limit: null, reason: null } satisfies KeptClock };
    keep(id, { ...NOTHING_KEPT, account: moving!.to, left, moved: { ...moving!, at }, ...goesOn });
    void check();
  }
  function followOwnMove(id: string, kept: Kept, { account, switching }: Session) {
    const { left, moving } = kept;
    if (account === moving!.to) return onArrived(id, kept);
    if (switching?.phase === "failed" && switching.at >= moving!.at) return keep(id, { moving: null });
    // The server stopped before the switch had begun.
    keep(id, { moving: null, left: left.slice(0, -1), look: moving!.at });
  }

  /** What was known is about the account it ran in. In another one only a message the person set for a time of day still means something. */
  function onMoved(id: string, { clock, pane, left }: Kept) {
    move(id);
    keep(id, { ...NOTHING_KEPT, account: sessions.find(id)?.account ?? null, clock: byHand(clock) && clock!.limit === null ? clock : null, pane, left });
  }
  function followMoves() {
    for (const [id, kept] of all) {
      const session = sessions.find(id);
      if (!session) all.delete(id);
      if (!session || isMoving(session) || starting.has(id)) continue;
      if (kept.moving) followOwnMove(id, kept, session);
      else if (session.account !== kept.account) onMoved(id, kept);
    }
  }

  // ---- when its time has come --------------------------------------------------------------------
  const unsent = (id: string, clock: KeptClock, reason: ClockReason, limit = clock.limit) => keep(id, { clock: { ...clock, state: "unsent", reason, limit } });

  /** Not now, but perhaps soon. */
  function hold(id: string, clock: KeptClock, reason: ClockReason) {
    const waits = reason === "limit" || reason === "unread" ? RETRY_LIMIT : followsMove(clock) ? retryMoved : RETRY_SOON;
    const tries = later.get(id)?.tries ?? 0;
    if (tries >= waits.length) unsent(id, clock, reason);
    else later.set(id, { at: now() + waits[tries]!, tries: tries + 1 });
  }

  /** Claude Code said it would continue by itself: did it? */
  async function followWait(id: string, clock: KeptClock, still: () => boolean) {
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

  /** After a move: a question, or anything else in the place of the input box, is for the person, and the message waits for it. */
  async function lookForBox(id: string, clock: KeptClock, still: () => boolean) {
    const prompt = await messenger.prompt(id);
    if (!still()) return;
    const isThere = prompt !== null && prompt.busy !== "asking";
    if (isThere) deps.attention.question(id, "over");
    else if (prompt !== null || (await messenger.judge(id)) === "asking" || now() - Date.parse(clock.at!) > STARTED_MS) if (still()) deps.attention.question(id, "asks", ASKS);
  }

  async function send(id: string, clock: KeptClock, still: () => boolean) {
    const session = sessions.find(id);
    if (!session) return forget(id);
    const moved = followsMove(clock);
    // (also between two tries: the computer may have slept through the next one)
    if (now() - (later.get(id)?.at ?? Date.parse(clock.at!)) > CLOCK_LATE_MS) return unsent(id, clock, "missed");

    const resetsAt = clock.limit?.resetsAt ?? null;
    const reading = await limits.readingOf(session, Math.max(now() - READING_MS, resetsAt === null ? 0 : Date.parse(resetsAt)));
    if (!still()) return;
    if (reading === null && (moved || clock.limit !== null)) return hold(id, clock, "unread");
    const limit = reading && blockingLimit(reading, now(), clock.limit?.name.toLowerCase());
    if (limit && moved) return onStopped({ sessionId: id, account: session.account, limit, waiting: false, hook: true });
    if (limit) {
      if (clock.limit === null) return unsent(id, clock, "limit", limit);
      if (limit.resetsAt === null || sameReset(limit.resetsAt, resetsAt)) return hold(id, clock, "limit");
      if (clock.auto && !limit.session) return stopped(id, limit, false);
      return keep(id, { clock: { ...clock, at: afterReset(limit.resetsAt), limit } });
    }

    if (moved) await lookForBox(id, clock, still);
    if (!still()) return;
    // (as long as it is tried again when the box is unclear: a wait that is hidden delays the message, and does not stop it)
    const waitIsOver = moved || now() - Date.parse(resetsAt ?? clock.at!) >= ITS_TURN_MS;
    let entered: number | undefined | null = null;
    const entering = () => {
      entered = moves.get(id);
      keep(id, { clock: null, ...(moved ? { wentOnAt: iso(now()) } : clock.auto ? { spent: resetsAt, sentAt: iso(now()) } : {}) });
      if (session.account !== null) sentTo.set(session.account, now());
    };
    const sent = await messenger.send(id, clock.message, { pane: keptOf(id).pane, afterLimit: clock.auto && !moved, waitIsOver, still, entering }).catch((err: unknown) => {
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
        return moved ? hold(id, clock, sent) : unsent(id, clock, sent);
      case "typed":
      case "unconfirmed":
        return unsent(id, clock, sent);
      case "asked":
        return unsent(id, clock, "asking");
      case "waiting":
        if (moved) return hold(id, clock, "unclear");
        keep(id, { clock: { ...clock, state: "claude", at: resetsAt, auto: true } });
        return void later.set(id, { at: now() + MINUTE, tries: 0 });
      case "working":
        return clock.auto && !moved ? keep(id, { clock: null }) : hold(id, clock, "working");
      case "noisy":
        return hold(id, clock, "working");
      case "unclear":
        return hold(id, clock, "unclear");
    }
  }

  type Due = { id: string; at: number; look: boolean };
  /** One session is moved at a time: how full an account is after that, only its next reading says. */
  function nextLook(): Due[] {
    if (starting.size > 0 || [...all.values()].some(({ moving }) => moving !== null)) return [];
    return [...all].flatMap(([id, { look }]) => {
      const session = look === null ? null : sessions.find(id);
      const at = laterLook.get(id)?.at ?? timeOf(look);
      return session && !isMoving(session) && at <= now() ? [{ id, at, look: true }] : [];
    });
  }
  function nextDue(): Due | undefined {
    const time = (id: string, { state, at }: KeptClock) => later.get(id)?.at ?? (at === null ? 0 : Date.parse(at) + (state === "claude" ? ITS_TURN_MS : 0));
    const due = [...all].flatMap(([id, { clock }]) => {
      if (clock === null || (clock.state !== "set" && clock.state !== "claude")) return [];
      const at = time(id, clock);
      const session = sessions.find(id);
      if (session && isMoving(session)) return [];
      const account = session?.account ?? null;
      const pausing = clock.state === "set" && account !== null && Math.abs(now() - (sentTo.get(account) ?? -Infinity)) < PAUSE_MS;
      return at <= now() && !pausing ? [{ id, at, look: false }] : [];
    });
    return [...nextLook(), ...due].sort((a, b) => a.at - b.at)[0];
  }

  const failed = (id: string) => (err: unknown) => log(`session ${id}: its clock failed: ${(err as Error).message}`);
  let checking: Promise<void> | null = null;
  /** Attends to what is due, one after the other. */
  function check(): Promise<void> {
    checking ??= (async () => {
      followMoves();
      for (let due = nextDue(); due !== undefined && !closed; due = nextDue()) {
        const { id } = due;
        if (due.look) {
          const look = keptOf(id).look!;
          try {
            await tryMove(id, look);
          } catch (err) {
            failed(id)(err);
            if (keptOf(id).look === look) keep(id, { look: null });
          }
          continue;
        }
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
    all.set(id, kept);
    if (!session || (session.status !== "running" && session.status !== "starting" && !keepsItsVoice(session, "detached"))) {
      forget(id);
      continue;
    }
    held.set(id, atLimitNow(settings.get(), session));
    sessions.setClock(id, shown(kept), kept.moved);
  }

  /** A setting was changed, or what was chosen for a session: what stands follows it. */
  function onChoices() {
    if (all.size === 0) return;
    const now = settings.get();
    for (const id of [...all.keys()]) {
      const session = sessions.find(id);
      const before = held.get(id);
      if (!session || !before) continue;
      const after = atLimitNow(now, session);
      held.set(id, after);
      if (after.autoContinue !== before.autoContinue) followContinue(id);
      if (after.autoSwitch !== before.autoSwitch) followSwitch(id, after.autoSwitch);
    }
  }
  function followContinue(id: string) {
    const { clock, spent } = keptOf(id);
    if (!clock?.limit || clock.state === "unsent" || byHand(clock)) return;
    const auto = mayContinue(id, clock.limit, spent) && Date.parse(clock.limit.resetsAt!) > now();
    if (auto === clock.auto) return;
    if (clock.state === "claude") keep(id, { clock: { ...clock, auto } });
    else keep(id, { clock: { ...clock, auto, state: auto ? "set" : "limit", at: auto ? afterReset(clock.limit.resetsAt!) : clock.limit.resetsAt } });
  }
  function followSwitch(id: string, on: boolean) {
    const { clock } = keptOf(id);
    if (on) {
      if (clock?.limit && clock.state !== "unsent" && !byHand(clock)) planMove(id, clock.limit);
      return;
    }
    if (followsMove(clock) && clock!.state === "set") {
      move(id);
      keep(id, { clock: null });
    } else if (keptOf(id).look !== null || keptOf(id).stays) keep(id, { look: null, stays: false });
  }

  const unsubscribe = [
    settings.onChange(onChoices),
    sessions.onChange(() => {
      followMoves();
      onChoices();
    }),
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
      must(id);
      const { clock } = keptOf(id);
      move(id);
      if (clock) keep(id, { clock: null, ...(clock.limit ? { spent: clock.limit.resetsAt, refused: clock.limit.resetsAt } : {}) });
      return must(id);
    },

    /** Bytes a browser terminal sends to the session. To be told before the attention is, which forgets by them what was asked. */
    input(id: string, chunk: Uint8Array) {
      if (!isPersonInput(chunk)) return;
      limits.touched(id);
      const { clock, look } = keptOf(id);
      if (!clock || sessions.find(id)?.attention?.kind === "needs-input") return; // (an answer to a question, the limit's menu among them, is not a message)
      if (clock.state === "limit" && look === null) return;
      move(id);
      if (clock.state === "limit") return keep(id, { look: null });
      if (clock.state !== "claude") return keep(id, { clock: null });
      // Claude Code's own wait goes on until something is sent, or Esc calls it off: its screen will say.
      keep(id, { clock: { ...clock, auto: false }, look: null });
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
