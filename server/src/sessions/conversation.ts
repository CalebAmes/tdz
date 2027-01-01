// Which conversation a Claude session is in, as Claude's own hooks say (see "Signals" in shared/api.ts), and what is kept of a
// switch to another account.
import { basename, isAbsolute } from "node:path";
import { cleanName } from "../names.ts";

/** Claude's ids are UUIDs. This one goes into a command line: nothing else is taken for one. */
export const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Conversation = {
  id: string;
  /** Something has been said in it, so there is something to open again. */
  said: boolean;
  /** Where Claude saves it; looked for, never opened. Null: it did not say. */
  file: string | null;
  /** A turn is running: a prompt was sent, and its end was not reported yet. An interrupted turn has no end. */
  working: boolean;
};

/** A switch as it is stored: what is needed to carry on with it after a restart of this server, wherever it stopped. */
export type StoredSwitch = {
  from: string;
  to: string;
  /** "closing": Claude is being ended. "starting": it has ended, and is started (or was, a moment ago). The rest as in AccountSwitch. */
  phase: "waiting" | "closing" | "starting" | "opened" | "failed";
  at: string;
  reason: string | null;
  /** The conversation at the moment of the switch: what is opened again, in either account. */
  conversation: Conversation | null;
  /** The switch failed and it is being opened in `from` again. */
  back: boolean;
  /** There is nothing (more) to tell the person once it is opened: it went back, or they put it away. */
  quiet: boolean;
  /** tmux's id of the pane it runs in ("%3"), from the moment TDZ has that pane wait for the new start. */
  pane: string | null;
  /** It failed before Claude was asked to close: when Claude ends later, that has nothing to do with it. */
  untouched?: boolean;
};

const HOOKS = ["SessionStart", "UserPromptSubmit", "Stop", "StopFailure", "Notification"] as const;
const TASKS_MAX = 20;
const TASK_LENGTH = 80;
const PATH_MAX = 4096;

export type ClaudeNote = { event: (typeof HOOKS)[number]; id: string; file: string | null; source: string; tasks: string[] | null };

function taskText(task: unknown): string {
  const { type, what } = (task ?? {}) as Record<string, unknown>;
  const clean = (value: unknown) => (typeof value === "string" ? Array.from(cleanName(value.replace(/\s+/g, " "))).slice(0, TASK_LENGTH).join("") : "");
  const text = clean(what);
  return /agent/i.test(String(type)) ? `subagent${text ? `: ${text}` : ""}` : text || "a command";
}

/** The `claude` part of a signal, or null when it says nothing that can be used: it comes from a program in the session, which can send anything. */
export function parseClaudeNote(value: unknown): ClaudeNote | null {
  if (!value || typeof value !== "object") return null;
  const { event, id, file, source, tasks } = value as Record<string, unknown>;
  const hook = HOOKS.find((name) => name === event);
  if (!hook || typeof id !== "string" || !CONVERSATION_ID.test(id)) return null;
  const path = typeof file === "string" && file.length <= PATH_MAX && isAbsolute(file) && !/[\u0000-\u001f]/.test(file) && basename(file) === `${id}.jsonl` ? file : null;
  return { event: hook, id, file: path, source: typeof source === "string" ? source : "", tasks: Array.isArray(tasks) ? tasks.slice(0, TASKS_MAX).map(taskText) : null };
}

/** The conversation after a hook spoke. `idle`: it did so to say that Claude waits for a prompt. */
export function nextConversation(before: Conversation | null, note: ClaudeNote, idle: boolean): Conversation {
  const same = before?.id === note.id ? before : null;
  const file = note.file ?? same?.file ?? null;
  if (note.event === "SessionStart") {
    const fresh = note.source === "startup" || note.source === "clear";
    // (each hook is a program of its own, so the first prompt's can be here before this one)
    return { id: note.id, file, said: !fresh || same?.said === true, working: (note.source === "compact" || fresh) && same?.working === true };
  }
  if (note.event === "Notification") return { id: note.id, file, said: same?.said ?? true, working: !idle && before?.working === true };
  return { id: note.id, file, said: true, working: note.event === "UserPromptSubmit" };
}

/** What was stored, or null when it is not what this version writes. */
export function readStored<T>(text: string | null, isIt: (value: Record<string, unknown>) => boolean): T | null {
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && isIt(value as Record<string, unknown>) ? (value as T) : null;
  } catch {
    return null;
  }
}
export const isConversation = (value: Record<string, unknown>) => typeof value.id === "string" && CONVERSATION_ID.test(value.id);
export const isStoredSwitch = (value: Record<string, unknown>) => typeof value.from === "string" && typeof value.to === "string" && typeof value.phase === "string";
