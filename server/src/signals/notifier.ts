// From "a session's attention began" / "a session ended" to push messages, as Settings.notify chooses.
// (The app itself shows the same events from /ws/events; this is for devices where it is closed.)
import type { Session, Settings } from "../../../shared/api.ts";
import { noticeFor } from "../../../shared/notices.ts";
import type { NoticeEvent } from "../../../shared/notices.ts";
import type { Push } from "../push/index.ts";
import { keepsItsVoice } from "./attention.ts";
import type { AttentionManager, AttentionService } from "./attention.ts";

/**
 * Attention is told a moment after it began: a question answered at once (the person is sitting in
 * front of it) is not worth a buzz, and a hook that arrives right after the screen saw the
 * question gets its message in.
 */
const SETTLE_MS = 2500;
/** At most one message per session and kind within this time, however the agent flaps; what stands when it has passed is told then. */
const MIN_GAP_MS = 10_000;

const SETTING: Record<NoticeEvent, keyof Settings["notify"]> = { "needs-input": "needsInput", "turn-done": "turnDone", exited: "exited" };

export type NotifierOptions = {
  attention: Pick<AttentionService, "onRaised">;
  manager: Pick<AttentionManager, "find" | "onEnded">;
  settings: { get(): Settings };
  push: Pick<Push, "send">;
  settleMs?: number;
  minGapMs?: number;
};

export function createNotifier(options: NotifierOptions): { close(): void } {
  const { manager, settings, push } = options;
  const settleMs = options.settleMs ?? SETTLE_MS;
  const minGapMs = options.minGapMs ?? MIN_GAP_MS;
  /** Per session: the moment to look at what stands and tell it. */
  const pending = new Map<string, NodeJS.Timeout>();
  /** Per session and kind: when the last message went out. */
  const lastSent = new Map<string, number>();
  const key = (id: string, event: NoticeEvent) => `${id} ${event}`;

  function send(session: Session, event: NoticeEvent) {
    // The session id is short base32: fit for a push "Topic", so a newer message replaces an undelivered older one.
    push.send({ ...noticeFor(session, event), sessionId: session.id }, { urgency: event === "needs-input" ? "high" : "normal", topic: session.id });
  }

  /** Looks at a session after `delayMs`, unless a look is already planned: that one will see whatever stands by then. */
  function lookLater(id: string, delayMs: number) {
    if (pending.has(id)) return;
    const timer = setTimeout(() => {
      pending.delete(id);
      const session = manager.find(id);
      const event = session?.attention?.kind;
      if (!session || !event || !settings.get().notify[SETTING[event]]) return; // answered meanwhile, or not wanted
      // Too soon after the last message of this kind: it waits for the gap to pass — deferred, not dropped.
      const wait = (lastSent.get(key(id, event)) ?? -Infinity) + minGapMs - Date.now();
      if (wait > 0) return lookLater(id, wait);
      lastSent.set(key(id, event), Date.now());
      send(session, event);
    }, delayMs);
    timer.unref();
    pending.set(id, timer);
  }

  const unsubscribe = [
    options.attention.onRaised((id) => lookLater(id, settleMs)),
    manager.onEnded((session, why) => {
      if (keepsItsVoice(session, why)) return; // only detached from: what its agent just said is still to be told, and more may follow
      const timer = pending.get(session.id);
      if (timer) clearTimeout(timer);
      pending.delete(session.id);
      for (const event of Object.keys(SETTING) as NoticeEvent[]) lastSent.delete(key(session.id, event));
      // Only an end that is news: not one the person asked for, not a tmux client that merely let go.
      if (why === "ended" && settings.get().notify.exited) send(session, "exited");
    }),
  ];

  return {
    close() {
      for (const off of unsubscribe) off();
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    },
  };
}
