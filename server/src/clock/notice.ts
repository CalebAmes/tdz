// Noticing that a Claude Code session stopped because a usage limit is used up, and telling whoever wants to know.
// Two sources: its own hook ("limit", see "Signals" in shared/api.ts), and, for a session started without that
// hook, its screen. What limit it is and when it resets comes from the usage of the account it runs in, never from
// the message. Nothing is noticed of a session that is being moved to another account.
import type { ClockLimit, Session, UsageReading } from "../../../shared/api.ts";
import { blockingLimit, namedLimit } from "../../../shared/limits.ts";
import type { SettingsStore } from "../db/settings.ts";
import type { SessionManager } from "../sessions/manager.ts";
import type { AttentionService } from "../signals/attention.ts";
import type { UsageService } from "../usage/index.ts";
import { isMoving } from "./messenger.ts";
import type { Messenger } from "./messenger.ts";

/** A session that cannot say that it stopped is looked at once it has been quiet for this long; its account is asked at most this often for that. */
const STOPPED_MS = 10_000;
const ASK_MS = 10 * 60_000;
/** The usage could not be read when it stopped: when that is tried again. */
const READ_AGAIN_MS = [1, 3, 10].map((minutes) => minutes * 60_000);
/** Limits reset hours apart; two readings of one reset may differ a little. */
const SAME_RESET_MS = 10 * 60_000;
export const sameReset = (a: string | null, b: string | null) => a !== null && b !== null && Math.abs(Date.parse(a) - Date.parse(b)) < SAME_RESET_MS;

export type LimitStop = {
  sessionId: string;
  /** The account it ran in when it stopped. Null: not one TDZ knows, and then `limit.resetsAt` is null too. */
  account: string | null;
  /** `resetsAt` null: the usage could not be read. If it can some minutes later, this is told once more, with the time. */
  limit: ClockLimit;
  /** Claude Code says on its screen that it will wait for the reset and continue by itself. (It may say so some seconds later.) */
  waiting: boolean;
  /** Its own hook said so. Otherwise it was read off the screen, and the account's usage agrees. */
  hook: boolean;
};
export type LimitListener = (stop: LimitStop) => void;

export type LimitWatchDeps = {
  settings: Pick<SettingsStore, "get">;
  sessions: Pick<SessionManager, "find" | "list" | "onHostState" | "onEnded" | "onSwitching" | "onChange">;
  attention: Pick<AttentionService, "onSignal">;
  usage: Pick<UsageService, "since">;
  messenger: Pick<Messenger, "prompt">;
  /** Does the session's own hook say when it stops on a limit? Otherwise its screen is looked at. */
  saysLimits: (sessionId: string) => boolean;
  log: (message: string) => void;
  now?: () => number;
  /** STOPPED_MS; tests shorten it. */
  stoppedMs?: number;
  /** The waits before the usage is tried again. */
  readAgainMs?: number[];
};
export type LimitWatch = ReturnType<typeof createLimitWatch>;

export function createLimitWatch(deps: LimitWatchDeps) {
  const { sessions, messenger, log } = deps;
  const now = deps.now ?? Date.now;
  const listeners = new Set<LimitListener>();
  const goneListeners = new Set<(sessionId: string) => void>();
  /** Counts what is typed and sent, so that a look under way notices. */
  const moves = new Map<string, number>();
  const hooked = new Map<string, boolean>();
  const quiet = new Map<string, { output: string | null; timer: NodeJS.Timeout }>();
  const asked = new Map<string, number>();
  /** The reset that was told of last, for a session without the hook: its message stays on the screen. */
  const told = new Map<string, string | null>();
  /** What a hook said while the session waited to be moved. It counts if that comes to nothing. */
  const held = new Map<string, { message: string; account: string | null }>();
  const again = new Map<string, NodeJS.Timeout>();
  let closed = false;

  const failed = (id: string) => (err: unknown) => log(`session ${id}: its limit could not be looked at: ${(err as Error).message}`);
  function touched(id: string) {
    moves.set(id, (moves.get(id) ?? 0) + 1);
    clearTimeout(again.get(id));
    again.delete(id);
  }
  function forget(id: string) {
    touched(id);
    clearTimeout(quiet.get(id)?.timer);
    for (const map of [hooked, quiet, asked, told, held]) map.delete(id);
  }

  /** A reading of the account the session runs in now, made at `since` or later; null when there is none to be had. */
  async function readingOf(session: Session, since: number): Promise<UsageReading | null> {
    if (session.agent !== "claude" || session.account === null || session.fake !== deps.settings.get().fakeAgents) return null;
    return deps.usage.since(session.account, since);
  }

  async function notice(id: string, message: string, hook: boolean, tries = 0) {
    const session = sessions.find(id);
    if (session?.agent !== "claude") return;
    const { account } = session;
    if (isMoving(session)) return void (hook && held.set(id, { message, account }));
    const mark = moves.get(id);
    const named = namedLimit(message);
    const reading = await readingOf(session, now()); // (one from just before would not know yet)
    const limit = reading ? blockingLimit(reading, now(), named, hook) : hook && named !== null ? { name: named, resetsAt: null, session: named === "session" } : null;
    const wait = (deps.readAgainMs ?? READ_AGAIN_MS)[tries];
    if (hook && reading === null && account !== null && wait !== undefined && !closed && moves.get(id) === mark) {
      const timer = setTimeout(() => void notice(id, message, true, tries + 1).catch(failed(id)), wait);
      timer.unref();
      clearTimeout(again.get(id));
      again.set(id, timer);
    }
    if (limit === null || (tries > 0 && reading === null)) return; // the service was busy, or the words on the screen are about something else
    const prompt = await messenger.prompt(id);
    const after = sessions.find(id);
    if (closed || !after || moves.get(id) !== mark || after.account !== account) return;
    if (isMoving(after)) return void (hook && held.set(id, { message, account }));
    if (!hook && told.has(id) && (told.get(id) === limit.resetsAt || sameReset(told.get(id)!, limit.resetsAt))) return;
    told.set(id, limit.resetsAt);
    for (const listener of listeners) listener({ sessionId: id, account, limit, waiting: prompt?.busy === "waiting", hook });
  }

  // ---- without the hook: a turn that ended on an error leaves a quiet session of which nobody said anything ----
  function watchScreen(session: Session) {
    const { id, agent, lastOutputAt: output } = session;
    if (agent !== "claude" || closed) return;
    if (!hooked.has(id)) hooked.set(id, deps.saysLimits(id));
    if (hooked.get(id) || quiet.get(id)?.output === output) return;
    clearTimeout(quiet.get(id)?.timer);
    const timer = setTimeout(() => void lookForLimit(id).catch(failed(id)), deps.stoppedMs ?? STOPPED_MS);
    timer.unref();
    quiet.set(id, { output, timer });
  }
  async function lookForLimit(id: string) {
    const idle = () => {
      const session = sessions.find(id);
      return !closed && session?.status === "running" && !isMoving(session) && session.attention === null ? session : null;
    };
    const known = idle()?.clock;
    if (known === undefined || (known !== null && known.state !== "limit")) return;
    if (known === null && now() - (asked.get(id) ?? -Infinity) < ASK_MS) return;
    const prompt = await messenger.prompt(id);
    if (!prompt || !idle()) return;
    if (known !== null) {
      // It went on since. (With the hooks, a prompt that is sent says so.)
      if (prompt.limit === null) for (const listener of goneListeners) listener(id);
      return;
    }
    if (prompt.limit === null) return;
    asked.set(id, now());
    await notice(id, prompt.limit, false);
  }
  sessions.list().filter(({ status }) => status === "running").forEach(watchScreen);

  const unsubscribe = [
    sessions.onHostState(watchScreen),
    sessions.onEnded((session) => forget(session.id)),
    sessions.onSwitching((session) => forget(session.id)), // (what runs in it next may have been given the hook)
    sessions.onChange(() => {
      for (const [id, { message, account }] of held) {
        const session = sessions.find(id);
        if (session && isMoving(session)) continue;
        held.delete(id);
        if (session?.status === "running" && session.account === account) void notice(id, message, true).catch(failed(id));
      }
    }),
    deps.attention.onSignal((id, kind, message) => {
      if (kind === "limit") void notice(id, message, true).catch(failed(id));
      if (kind !== "clear") return;
      touched(id); // a prompt was sent, here or elsewhere, or Claude Code went on by itself
      held.delete(id);
    }),
  ];

  return {
    /** Called each time a session has stopped on a limit that is used up. */
    onStopped(listener: LimitListener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Called when the message is no longer on the screen of a session whose hooks would not say that it went on. */
    onGone(listener: (sessionId: string) => void) {
      goneListeners.add(listener);
      return () => void goneListeners.delete(listener);
    },
    readingOf,
    /** Somebody typed into it: what is being looked up is no longer about now. */
    touched,
    close() {
      closed = true;
      for (const { timer } of quiet.values()) clearTimeout(timer);
      for (const timer of again.values()) clearTimeout(timer);
      unsubscribe.forEach((stop) => stop());
    },
  };
}
