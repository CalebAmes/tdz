// Typing a message into Claude Code for the person: is its prompt free, and did the message arrive? Used by
// the clock, and by whatever else has to say something to a session. It decides nothing about when or why.
//
// The one question asked is "is this Claude Code's own input box, and is it empty?" (prompt.ts). Questions are not
// looked for by their wording alone: one nobody has seen before has no such box, and that is enough to stay out.
import type { Session } from "../../../shared/api.ts";
import { agentIsAsking } from "../../../shared/asking.ts";
import type { SessionManager } from "../sessions/manager.ts";
import type { AttentionService } from "../signals/attention.ts";
import type { PaneRef } from "../tmux/index.ts";
import { paneConsole, terminalConsole } from "./console.ts";
import type { Console, PanePort } from "./console.ts";
import { holds, readPrompt, readStand } from "./prompt.ts";
import type { Prompt, Stand } from "./prompt.ts";

/** Nothing was printed for this long: what is on the screen is not about to change. */
const QUIET_MS = 5000;
/** How long the pasted text may take to show up in the input box, and to leave it after Enter. */
const LAND_MS = 3000;
const LEAVE_MS = 5000;
/** How long the box may be gone from the screen after that, before something else has taken its place. */
const BACK_MS = 1500;
const LOOK_MS = 100;

/** What stands between a message and the session now.
 *  "asking": a question or a menu. "typed": there is text in the box. "waiting": Claude Code waits for a reset and will continue by itself.
 *  "noisy": it printed something a moment ago. "switching": it is being moved to another account. "unclear": the empty box is not there for sure. */
export type Obstacle = "asking" | "typed" | "working" | "waiting" | "noisy" | "switching" | "unclear";

/** "sent": it left the box. Any Obstacle: nothing was typed.
 *  "unconfirmed": it was pasted and did not show up as it should, or stayed. It may be in the box; Enter was not pressed in the first case.
 *  "asked": Enter was pressed, and a question took the place of the box: the message may not have been said.
 *  "dropped": `still` said no, or a switch to another account began. No Enter was pressed; the text may be in the box. */
export type Sent = "sent" | "unconfirmed" | "asked" | "dropped" | Obstacle;

export type SendOptions = {
  /** In a tmux session TDZ is merely attached to: the pane that is meant. Without it the one that is shown. */
  pane?: PaneRef | null;
  /** Only when the limit's message is still the latest thing above the box: the session has not gone on since. */
  afterLimit?: boolean;
  /** Claude Code would have continued by itself by now, or cannot, as in another account: what a narrow terminal cuts off under the box
   *  does not matter then. Without it a box under which such a wait may be hidden is "unclear". */
  waitIsOver?: boolean;
  /** Asked before every step. */
  still?: () => boolean;
  /** Called when the text is in the box, right before Enter. */
  entering?: () => void;
};

export type MessengerDeps = {
  sessions: Pick<SessionManager, "find" | "reach">;
  attention: Pick<AttentionService, "input">;
  tmux: PanePort;
  now?: () => number;
};
export type Messenger = ReturnType<typeof createMessenger>;

/** It waits to be moved to another account, or is being moved: nothing is said to it, and nothing it says is about the account it will be in. */
export const isMoving = ({ switching }: Session): boolean => switching?.phase === "waiting" || switching?.phase === "switching";

export function createMessenger({ sessions, attention, tmux, now = Date.now }: MessengerDeps) {
  /** Sessions a message is being typed into. */
  const typing = new Set<string>();
  /** What stood above the box when a session was found printing. */
  const noisy = new Map<string, { above: string; at: number }>();
  let closed = false;

  async function consoleOf(id: string, pane: PaneRef | null): Promise<Console | null> {
    const reach = sessions.reach(id);
    if (!reach?.tmux) return reach && terminalConsole(reach);
    const meant = pane ?? (await tmux.paneRef(reach.tmux.known, reach.tmux.clientPid).catch(() => null));
    return meant && paneConsole(tmux, meant);
  }
  const lookAt = async (console: Console | null) => (await console?.look().catch(() => null)) ?? null;
  async function promptIn(console: Console | null): Promise<Prompt | null> {
    const seen = await lookAt(console);
    return seen && readPrompt(seen);
  }

  /** Did it print just now? A line that only repaints what is under the box (a status line with a clock) does not count, which takes two looks to tell. */
  function isNoisy(session: Session, { above }: Prompt): boolean {
    const before = noisy.get(session.id);
    noisy.delete(session.id);
    if (session.lastOutputAt === null || now() - Date.parse(session.lastOutputAt) >= QUIET_MS) return false;
    if (before?.above === above && now() - before.at >= QUIET_MS) return false;
    noisy.set(session.id, before?.above === above ? before : { above, at: now() });
    return true;
  }

  async function obstacle(id: string, console: Console | null, { afterLimit = false, waitIsOver = false }: SendOptions): Promise<Obstacle | null> {
    const seen = await lookAt(console);
    const session = sessions.find(id);
    if (!session || closed) return "unclear";
    if (isMoving(session)) return "switching";
    if (session.attention?.kind === "needs-input") return "asking";
    const prompt = seen && readPrompt(seen);
    if (!prompt) return seen && agentIsAsking(seen) ? "asking" : "unclear";
    if (prompt.busy !== null) return prompt.busy;
    if (prompt.typed !== "") return "typed";
    if ((afterLimit && prompt.limit === null) || (prompt.mayHideWait && !waitIsOver)) return "unclear";
    return isNoisy(session, prompt) ? "noisy" : null;
  }

  async function until(check: () => Promise<boolean>, withinMs: number): Promise<boolean> {
    for (const deadline = Date.now() + withinMs; ; ) {
      if (await check()) return true;
      if (closed || Date.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
    }
  }

  async function type(id: string, console: Console, message: string, still: () => boolean, entering: () => void): Promise<Sent> {
    const isThere = async () => {
      const prompt = await promptIn(console);
      return prompt !== null && prompt.busy === null && holds(prompt, message);
    };
    await console.paste(message);
    const landed = await until(async () => !still() || (await isThere()), LAND_MS);
    if (!still()) return "dropped";
    if (!landed || sessions.find(id)?.attention?.kind === "needs-input") return "unconfirmed";
    entering();
    await console.enter();
    attention.input(id, Buffer.from(message));
    if (!(await until(async () => !(await isThere()), LEAVE_MS))) return "unconfirmed";
    const back = await until(async () => {
      const prompt = await promptIn(console);
      return prompt !== null && prompt.busy !== "asking";
    }, BACK_MS);
    return back || closed ? "sent" : "asked";
  }

  return {
    /** What the session's input box shows now; null when there is none, or none to be told for sure. */
    prompt: async (id: string, pane: PaneRef | null = null): Promise<Prompt | null> => promptIn(await consoleOf(id, pane)),

    /** What a session that stopped on its limit shows; null when it cannot be read. */
    async stand(id: string): Promise<Stand | null> {
      const seen = await lookAt(await consoleOf(id, null));
      return seen && readStand(seen);
    },

    /** Could a message be typed into the session now? Null: yes. Only looks. */
    judge: async (id: string, options: SendOptions = {}): Promise<Obstacle | null> => obstacle(id, await consoleOf(id, options.pane ?? null), options),

    /** The pane a tmux session TDZ is attached to shows now, for `pane` above. */
    async shownPane(id: string): Promise<PaneRef | null> {
      const attached = sessions.reach(id)?.tmux?.clientPid ?? null;
      return attached === null ? null : tmux.paneRef(null, attached).catch(() => null);
    },

    /** Judges, pastes the message, reads it back off the screen and only then presses Enter. Never twice, whatever happens in between. */
    async send(id: string, message: string, { pane = null, still = () => true, entering = () => {}, ...judged }: SendOptions = {}): Promise<Sent> {
      if (typing.has(id)) return "noisy";
      typing.add(id);
      try {
        const console = await consoleOf(id, pane);
        const inTheWay = await obstacle(id, console, judged);
        if (inTheWay !== null || console === null) return inTheWay ?? "unclear";
        const goesOn = () => {
          const session = sessions.find(id);
          return !closed && session !== null && !isMoving(session) && still();
        };
        if (!goesOn()) return "dropped";
        return await type(id, console, message, goesOn, entering);
      } finally {
        typing.delete(id);
      }
    },

    forget: (id: string) => void noisy.delete(id),
    close: () => void (closed = true),
  };
}
