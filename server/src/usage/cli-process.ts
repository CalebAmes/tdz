// Asking a CLI something: start it, exchange lines of JSON, and make sure it is gone afterwards.
//
// It is started like a session's command, through the person's login shell, so it is found and set up the same
// way. Whatever else that shell or the CLI prints is skipped, and nothing of it is kept.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { setPriority } from "node:os";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import type { UsageCli } from "../../../shared/api.ts";
import { shellInvocation, shellQuote, terminalEnv } from "../sessions/command.ts";

/** Behind everything a person waits for (0 is normal, 19 the lowest). */
const NICENESS = 10;
/** After its answer the CLI gets this long to end by itself, and after a polite "terminate" this long again before it is killed. */
const LEAVE_MS = 1500;
/** A killed process that is still there after this is stuck in the system; nobody waits for it any longer. */
const KILLED_MS = 1500;
const POLL_MS = 25;
/** A line longer than this is not an answer to anything TDZ asks. */
const LINE_MAX = 1024 * 1024;

export type Message = Record<string, unknown>;
export type Send = (message: Message) => void;

export type Exchange<T> = {
  /** As a person would type it. */
  command: string;
  /** The account's config folder; null: the CLI's usual one. */
  configDir: string | null;
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal: AbortSignal;
  /** What to say first. Absent: the CLI's stdin is closed. */
  begin?: (send: Send) => void;
  /** Every JSON object the CLI prints on a line of its own, until this returns the answer. */
  onMessage: (message: Message, send: Send) => T | undefined;
};

export type Ending<T> = {
  /** `code`: it ended without an answer; null when a signal ended it or it never started. */
  result: { answer: T } | { code: number | null } | "timeout";
  /** Set when it could not be made to end: says whether it is still there. */
  leftover: (() => boolean) | null;
};

const CONFIG_VARIABLE: Record<UsageCli, string> = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" };

/** The environment sessions get, without what an agent or tmux around the server left in it. */
export function readerEnv(base: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(terminalEnv(base)).filter(([key]) => !/^(CLAUDE|TMUX)/.test(key)));
}

export async function converse<T>(cli: UsageCli, exchange: Exchange<T>): Promise<Ending<T>> {
  const { file, args } = shellInvocation(exchange.command, exchange.env);
  // set inside the shell, after the person's own profile files
  if (exchange.configDir !== null) args.push(`export ${CONFIG_VARIABLE[cli]}=${shellQuote(exchange.configDir)}\n${args.pop()}`);

  // Its own process group, so that everything it starts can be ended with it.
  const child = spawn(file, args, { cwd: exchange.cwd, env: exchange.env, stdio: [exchange.begin ? "pipe" : "ignore", "pipe", "ignore"], detached: true });
  if (child.pid !== undefined) {
    try {
      setPriority(child.pid, NICENESS);
    } catch {
      // gone already, or not allowed: then at the normal priority
    }
  }
  child.stdin?.on("error", () => {}); // it stopped listening; its end says the rest
  const send: Send = (message) => child.stdin?.write(JSON.stringify(message) + "\n");

  let deadline: NodeJS.Timeout | undefined;
  let giveUp = () => {};
  const result = await new Promise<Ending<T>["result"]>((resolve) => {
    giveUp = () => resolve("timeout");
    deadline = setTimeout(giveUp, exchange.timeoutMs);
    exchange.signal.addEventListener("abort", giveUp);
    if (exchange.signal.aborted) giveUp();
    child.on("error", () => resolve({ code: null }));
    child.on("close", (code) => resolve({ code })); // it has ended, and all it printed was read
    createInterface({ input: child.stdout! }).on("line", (line) => {
      if (!line.startsWith("{") || line.length > LINE_MAX) return;
      let answer: T | undefined;
      try {
        answer = exchange.onMessage(JSON.parse(line) as Message, send);
      } catch {
        return; // not JSON
      }
      if (answer !== undefined) resolve({ answer });
    });
    exchange.begin?.(send);
  });
  clearTimeout(deadline);
  exchange.signal.removeEventListener("abort", giveUp);

  const gone = exchange.signal.aborted ? !signalGroup(child, "SIGKILL") : await end(child, result !== "timeout");
  child.stdout?.destroy();
  return { result, leftover: gone ? null : () => groupAlive(child) };
}

/** Ends the CLI and whatever it started; `politely`: it is given the time to leave by itself. Says whether all of it is gone. */
async function end(child: ChildProcess, politely: boolean): Promise<boolean> {
  child.stdin?.end();
  if (politely && (await groupGone(child, LEAVE_MS))) return true;
  signalGroup(child, "SIGTERM");
  if (await groupGone(child, LEAVE_MS)) return true;
  signalGroup(child, "SIGKILL");
  return groupGone(child, KILLED_MS);
}

async function groupGone(child: ChildProcess, withinMs: number): Promise<boolean> {
  for (const deadline = Date.now() + withinMs; groupAlive(child); await delay(POLL_MS)) {
    if (Date.now() >= deadline) return false;
  }
  return true;
}

function groupAlive(child: ChildProcess): boolean {
  return signalGroup(child, 0);
}

/** False when there is nobody left to receive it. */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals | 0): boolean {
  if (child.pid === undefined) return false;
  try {
    return process.kill(-child.pid, signal);
  } catch {
    return false;
  }
}
