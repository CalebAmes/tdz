// Session.attention — "the agent needs you" — worked out from its two sources:
//   hooks   the CLI itself says so through bin/tdz-signal → POST /api/signal
//   screen  the session host sees one of the known question wordings at the bottom of the screen
// and from what the person does.
//
// The session manager holds the value (it is part of Session and goes out on /ws/events); this
// module decides what it should be. The rules, in one place:
//  - "needs-input" outranks "turn-done": a finished turn never hides a pending question.
//  - A hook's word is kept over the screen's (it has the message). The screen confirms it: a
//    question that was seen on the screen ends when the screen no longer shows it — whoever
//    answered it, wherever (this app, another tmux client).
//  - Typing into the session clears attention — except a question that is on the screen at that
//    moment: an arrow key in a dialog only moves the selection, and the screen will say when the
//    dialog is gone. So what typing clears is what the screen cannot vouch for: a finished turn,
//    and a needs-input signalled by hand (a script calling tdz-signal), which otherwise stays —
//    also across the agent's own "turn done".
//  - `at` says when this attention began. It changes only with the kind, after a clear, or when a
//    hook reports a different message than the one standing (a new question, a new turn's end) —
//    so "one notification per (kind, at)" is right for everyone who listens.
//  - What stands is stored (store.ts) and put back when the server starts again, with its `at`.
//  - A session TDZ is merely detached from (it started it inside tmux and has no client on it for
//    now) keeps its attention and goes on signalling: the agent is still running. Nobody reads its
//    screen meanwhile, so there the hooks have the only word: a "turn done" takes the place of a
//    question the screen had vouched for. When a client is attached again the screen is read anew.
import type { Attention, Session } from "../../../shared/api.ts";
import { ApiFailure, badInput } from "../errors.ts";
import { cleanName } from "../names.ts";
import type { HostState } from "../sessions/host.ts";
import type { EndReason } from "../sessions/manager.ts";
import type { AttentionStore } from "./store.ts";

/** "limit": a turn that is over because a usage limit is used up; for the attention one like any other. "session" says nothing about attention: see noteClaude. */
export const SIGNAL_KINDS = ["needs-input", "turn-done", "limit", "clear", "session"] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];
type AttentionSignal = Exclude<SignalKind, "session">;

export const MESSAGE_MAX = 200;
/** A session may signal this often per second; what comes faster is folded into the latest, applied when the second is over. */
const SIGNALS_PER_SECOND = 10;

/** What this module needs from the session manager. */
export type AttentionManager = {
  find(id: string): Session | null;
  /** The live session that (id, token) may speak for, else null. */
  signalSession(id: unknown, token: unknown): Session | null;
  setAttention(id: string, attention: Attention | null): void;
  onHostState(listener: (session: Session, state: HostState) => void): () => void;
  /** Once per session when it is over for TDZ; `why` tells an end by itself from one the person asked for and from a tmux client letting go. */
  onEnded(listener: (session: Session, why: EndReason) => void): () => void;
  /** Takes what a hook of Claude Code said about its conversation, unchecked. `idle`: the hook says that Claude waits for a prompt. */
  noteClaude?(id: string, claude: unknown, idle: boolean): void;
  /** The session goes on with another process: what the last one said or asked is over. */
  onSwitching?(listener: (session: Session) => void): () => void;
};

export type AttentionOptions = {
  manager: AttentionManager;
  /** Where standing attention is kept across restarts. Absent: it is not kept. */
  store?: AttentionStore;
  now?: () => Date;
  log?: (message: string) => void;
};

/** Called with what a session's hooks say, as it is acted on. */
export type SignalListener = (sessionId: string, kind: SignalKind, message: string) => void;
/** Called when a session's attention newly begins (not when a known one is merely confirmed, or put back after a restart). */
export type RaisedListener = (sessionId: string, kind: Attention["kind"]) => void;

/**
 * Does a session that has just ended for TDZ keep its voice? One TDZ started inside tmux and
 * is now only detached from does: what runs in it goes on, and goes on signalling.
 */
export const keepsItsVoice = (session: Session, why: EndReason) => why === "detached" && session.tmux?.role === "launch";

export type AttentionService = {
  /** The body of POST /api/signal. Throws 400 for a malformed one, 403 for an unknown session or a wrong token. */
  signal(body: unknown): void;
  /** Bytes a browser terminal sent to the session. */
  input(sessionId: string, chunk: Uint8Array): void;
  /**
   * For a session the server itself waits for, to type into it, and whose input box it looks for:
   *  "asks"  something else is on the screen. Needs the person, until told otherwise, whatever the host makes of the screen.
   *  "over"  the input box is there.
   *  "left"  nobody waits any more: what stands now goes like any other.
   */
  question(sessionId: string, what: "asks" | "over" | "left", message?: string): void;
  onRaised(listener: RaisedListener): () => void;
  onSignal(listener: SignalListener): () => void;
  close(): void;
};

/** A hook's message made safe to store and show: one line, no control characters, at most MESSAGE_MAX characters. */
export function cleanMessage(value: unknown): string {
  if (typeof value !== "string") return "";
  // Line breaks and other control characters become spaces; the invisible ones names may not carry go too.
  const line = cleanName(value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")).replace(/\s+/g, " ");
  const characters = Array.from(line);
  return characters.length > MESSAGE_MAX ? characters.slice(0, MESSAGE_MAX - 1).join("") + "…" : line;
}

// What a terminal sends by itself while the person is only looking: focus in/out reports and mouse
// reports (SGR and the older three-byte form), and its answers to what a program asks it when it starts: which
// terminal it is, where the cursor is, its modes, size, colors and version. Scrolling or focusing a session answers nothing.
const TERMINAL_REPORTS = new RegExp(
  [
    /\x1b\[[IO]|\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[M[\s\S]{3}/,
    /\x1b\[[?>=][\d;]*c|\x1b\[\??\d+;\d+R|\x1b\[\??\d+(?:;\d+)*n|\x1b\[\??[\d;]+\$y|\x1b\[\?\d+u|\x1b\[[468];\d+;\d+t/,
    /\x1b\][\d;]+[^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P_][^\x1b]*\x1b\\/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "g",
);

/** True when the bytes hold something the person typed or pasted. */
export function isPersonInput(chunk: Uint8Array): boolean {
  return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString("latin1").replace(TERMINAL_REPORTS, "") !== "";
}

/** What is remembered per live session besides the attention itself. */
type Watch = {
  /** The host's latest word: a question wording is on the screen. */
  asking: boolean;
  /** The standing needs-input has been seen on the screen (so the screen also ends it). */
  seen: boolean;
  /** The server says that a question stands, and will say when it does not (see AttentionService.question). */
  told: boolean;
  /**
   * A "turn done" that arrived while such a question still stood: the agent was answered and finished
   * before the host looked at the screen again (a refusal ends a turn at once). It takes the question's
   * place when the screen says the question is gone.
   */
  done: { at: string; message: string } | null;
};

/** How many signals a session sent in the running second, and the one held back when that was too many. */
type Flow = { count: number; held: { kind: AttentionSignal; message: string } | null; timer: NodeJS.Timeout };

export function createAttention(options: AttentionOptions): AttentionService {
  const { manager, store } = options;
  const now = options.now ?? (() => new Date());
  const watches = new Map<string, Watch>();
  const raisedListeners = new Set<RaisedListener>();
  const signalListeners = new Set<SignalListener>();
  const flows = new Map<string, Flow>();
  /** What the store holds per session, to write only changes. */
  const stored = new Map<string, string>();

  function watchOf(id: string): Watch {
    let watch = watches.get(id);
    if (!watch) watches.set(id, (watch = { asking: false, seen: false, told: false, done: null }));
    return watch;
  }

  /** Brings the store in line with what stands for this session now. */
  function keep(id: string) {
    if (!store) return;
    const attention = manager.find(id)?.attention ?? null;
    const seen = watches.get(id)?.seen ?? false;
    const next = attention ? JSON.stringify([attention, seen]) : undefined;
    if (next === stored.get(id)) return;
    try {
      if (attention) store.save({ sessionId: id, attention, seen });
      else store.remove(id);
    } catch (err) {
      // Not being able to remember it must not stop the signal itself.
      return options.log?.(`session ${id}: could not store its attention: ${(err as Error).message}`);
    }
    if (next === undefined) stored.delete(id);
    else stored.set(id, next);
  }

  function set(id: string, attention: Attention | null) {
    manager.setAttention(id, attention);
    keep(id);
  }

  /** A new attention begins. */
  function raise(id: string, attention: Attention) {
    set(id, attention);
    for (const listener of raisedListeners) listener(id, attention.kind);
  }

  function forget(id: string) {
    watches.delete(id);
    const flow = flows.get(id);
    if (flow) clearTimeout(flow.timer);
    flows.delete(id);
    keep(id);
  }

  /**
   * Lets a session's signals through at a sane pace: a hook gone wild must not keep every open
   * browser repainting. Beyond the limit only the latest is kept, and takes effect when the second is over.
   */
  function paced(id: string, kind: AttentionSignal, message: string) {
    let flow = flows.get(id);
    if (!flow) {
      const timer = setTimeout(() => {
        flows.delete(id);
        const session = manager.find(id);
        if (flow?.held && session) onHook(session, flow.held.kind, flow.held.message);
      }, 1000);
      timer.unref();
      flows.set(id, (flow = { count: 0, held: null, timer }));
    }
    flow.count += 1;
    if (flow.count > SIGNALS_PER_SECOND) flow.held = { kind, message };
    return flow.count <= SIGNALS_PER_SECOND;
  }

  function onHook(session: Session, signal: AttentionSignal, message: string) {
    apply(session, signal === "limit" ? "turn-done" : signal, message);
    for (const listener of signalListeners) listener(session.id, signal, message);
  }

  function apply(session: Session, kind: Exclude<AttentionSignal, "limit">, message: string) {
    const watch = watchOf(session.id);
    const current = session.attention;
    if (kind === "clear") {
      watch.seen = false;
      watch.told = false;
      watch.done = null;
      return set(session.id, null);
    }
    if (kind === "turn-done" && current?.kind === "needs-input") {
      // A question stands. One the screen vouches for is about to leave it (see Watch.done); one made by hand stays.
      if (!watch.seen) return;
      const live = session.status === "running" || session.status === "starting";
      if (live) {
        watch.done = { at: now().toISOString(), message };
        return;
      }
      // Detached: no host is reading the screen, so it will never say that the question is gone.
      // The agent finishing its turn is the only word there is that it was answered (elsewhere: in tmux itself).
      watch.asking = false;
    }
    // The same kind again is a new event only when it brings a different message; otherwise it confirms what stands.
    if (current?.kind !== kind || (message !== "" && current.message !== "" && message !== current.message)) {
      watch.seen = kind === "needs-input" && watch.asking;
      watch.done = null;
      return raise(session.id, { kind, source: "hook", at: now().toISOString(), message });
    }
    set(session.id, { kind, source: "hook", at: current.at, message: message || current.message });
  }

  function onScreen(session: Session, asking: boolean) {
    const watch = watchOf(session.id);
    if (asking === watch.asking) return;
    watch.asking = asking;
    const current = session.attention;
    if (asking) {
      watch.seen = true;
      if (current?.kind === "needs-input") keep(session.id); // now vouched for by the screen
      else raise(session.id, { kind: "needs-input", source: "screen", at: now().toISOString(), message: "" });
    } else if (current?.kind === "needs-input" && (current.source === "screen" || watch.seen) && !watch.told) {
      const done = watch.done;
      watch.seen = false;
      watch.done = null;
      if (done) raise(session.id, { kind: "turn-done", source: "hook", ...done });
      else set(session.id, null);
    }
  }

  function onInput(session: Session) {
    // A question that is on the screen right now is over when it leaves the screen, not with any key.
    const watch = watchOf(session.id);
    if (session.attention?.kind === "needs-input" && (watch.asking || watch.told)) return;
    watch.seen = false;
    watch.done = null;
    set(session.id, null);
  }

  // What stood when the server last ran, for the sessions that are still running. A question that
  // had been seen on the screen is taken to be there still: the host's first word settles it.
  for (const { sessionId, attention, seen } of store?.all() ?? []) {
    stored.set(sessionId, JSON.stringify([attention, seen]));
    manager.setAttention(sessionId, attention);
    if (manager.find(sessionId)?.attention) watches.set(sessionId, { asking: attention.kind === "needs-input" && seen, seen, told: false, done: null });
    keep(sessionId); // gone, or no longer running: the row goes
  }

  const unsubscribe = [
    // Without `asking` the host has not looked at its screen yet (it has just started) or is too old to: no news.
    manager.onHostState((session, state) => {
      if (state.asking !== undefined) onScreen(session, state.asking);
    }),
    manager.onEnded((session, why) => {
      if (!keepsItsVoice(session, why)) forget(session.id);
    }),
    manager.onSwitching?.((session) => forget(session.id)) ?? (() => {}),
  ];

  return {
    signal(body) {
      if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
      const { sessionId, token, kind, message, claude } = body as Record<string, unknown>;
      if (typeof kind !== "string" || !(SIGNAL_KINDS as readonly string[]).includes(kind)) throw badInput(`kind must be one of: ${SIGNAL_KINDS.join(", ")}`);
      if (message !== undefined && typeof message !== "string") throw badInput("message must be text");
      const session = manager.signalSession(sessionId, token);
      if (!session) throw new ApiFailure(403, "refused", "unknown session or wrong token");
      if (claude !== undefined) manager.noteClaude?.(session.id, claude, kind === "turn-done");
      if (kind === "session") return;
      const clean = cleanMessage(message);
      if (paced(session.id, kind as AttentionSignal, clean)) onHook(session, kind as AttentionSignal, clean);
    },

    input(sessionId, chunk) {
      const session = manager.find(sessionId);
      if (session?.attention && isPersonInput(chunk)) onInput(session);
    },

    question(sessionId, what, message = "") {
      const session = manager.find(sessionId);
      if (!session) return;
      const watch = watchOf(sessionId);
      const { attention } = session;
      watch.told = what === "asks";
      if (what === "asks" && attention?.kind !== "needs-input") raise(sessionId, { kind: "needs-input", source: "screen", at: now().toISOString(), message });
      // (one the host sees as well ends when the host no longer does)
      if (what === "over" && attention?.kind === "needs-input" && attention.source === "screen" && !watch.asking) set(sessionId, null);
    },

    onRaised(listener) {
      raisedListeners.add(listener);
      return () => raisedListeners.delete(listener);
    },

    onSignal(listener) {
      signalListeners.add(listener);
      return () => signalListeners.delete(listener);
    },

    close() {
      for (const off of unsubscribe) off();
      for (const flow of flows.values()) clearTimeout(flow.timer);
      flows.clear();
      raisedListeners.clear();
      signalListeners.clear();
    },
  };
}
