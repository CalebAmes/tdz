// Ending the command, and everything it started.
//
// Signalling the command's own process group is not enough: the command is usually a shell, and an
// interactive shell gives each job its own process group. So every stop step looks at the process
// tree below the command and signals all of it.

import { STOP_STEP_MS } from "./protocol.ts";
import { listProcesses, withDescendants } from "./process-tree.ts";

export type StopMode = "polite" | "now";

/**
 * polite: SIGHUP, then SIGTERM after one step, then SIGKILL after another — each to whatever is
 *         still alive of the tree, also after the command itself has gone.
 * now:    SIGKILL to the whole tree at once.
 * Without a stop request nothing is ever signalled: what a command leaves running when it exits by
 * itself is its own business.
 */
export class TreeStopper {
  /** The pty child. It is a session leader, so its pid is also its process-group id. */
  readonly #rootPid: number;
  readonly #stepMs: number;
  readonly #reportError: (message: string) => void;
  // The tree as last seen: pid → process group. Remembered between steps because once a parent
  // dies its children are handed to init and can no longer be found from the root. A remembered
  // pid is only trusted while ps still shows it in the same group (pids get reused).
  #known = new Map<number, number>();
  #timers: NodeJS.Timeout[] = [];
  #requested = false;
  #rootExited = false;
  #settle: () => void = () => {};

  /** Resolves when there is nothing left for the stopper to do (at the latest two steps after the command exited). */
  readonly settled: Promise<void>;

  constructor(rootPid: number, reportError: (message: string) => void, stepMs: number = STOP_STEP_MS) {
    this.#rootPid = rootPid;
    this.#stepMs = stepMs;
    this.#reportError = reportError;
    this.settled = new Promise((resolve) => {
      this.#settle = resolve;
    });
  }

  stop(mode: StopMode): void {
    if (mode === "now") {
      this.#requested = true;
      this.#signalTree("SIGKILL");
      this.#finish();
      return;
    }
    // A second polite request must not restart the clock.
    if (this.#requested) return;
    this.#requested = true;
    this.#signalTree("SIGHUP");
    this.#timers = [
      setTimeout(() => this.#escalate("SIGTERM"), this.#stepMs),
      setTimeout(() => {
        this.#signalTree("SIGKILL");
        this.#finish();
      }, this.#stepMs * 2),
    ];
  }

  /**
   * Call when the command itself has exited. From here on its pid may be reused, so it is no longer
   * signalled as such; a polite stop in progress carries on for the survivors of its tree.
   */
  commandExited(): void {
    this.#rootExited = true;
    if (this.#timers.length === 0) {
      this.#finish();
      return;
    }
    this.#refresh();
    if (this.#known.size === 0) this.#finish();
  }

  #escalate(signal: NodeJS.Signals): void {
    this.#signalTree(signal);
    if (this.#rootExited && this.#known.size === 0) this.#finish();
  }

  #finish(): void {
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
    this.#settle();
  }

  /**
   * Brings #known up to date: what is left of the tree we knew, plus what it has started since.
   * Returns the host's own process group (null if the process table could not be read).
   */
  #refresh(): number | null {
    const table = listProcesses();
    const next = new Map<number, number>();
    if (!table) {
      this.#reportError("cannot read the process table from ps; only the command's own process group is signalled");
      this.#known = next;
      return null;
    }
    const roots = this.#rootExited ? [] : [this.#rootPid];
    for (const [pid, pgid] of this.#known) {
      if (table.get(pid)?.pgid === pgid) roots.push(pid);
    }
    for (const pid of withDescendants(table, roots)) next.set(pid, (table.get(pid) as { pgid: number }).pgid);
    this.#known = next;
    return table.get(process.pid)?.pgid ?? null;
  }

  #signalTree(signal: NodeJS.Signals): void {
    const ownGroup = this.#refresh();
    const isForbiddenGroup = (pgid: number) => pgid <= 1 || pgid === ownGroup || pgid === process.pid;
    // The command's own group is signalled whatever the process table says (or fails to say). While
    // any member is alive the id cannot have been given to anyone else; once none is, this is ESRCH.
    const groups = new Set([this.#rootPid, ...this.#known.values()].filter((pgid) => !isForbiddenGroup(pgid)));
    for (const pgid of groups) this.#kill(-pgid, signal);
    // Members of a group we must not signal as a whole are signalled one by one.
    for (const [pid, pgid] of this.#known) {
      if (isForbiddenGroup(pgid) && pid > 1 && pid !== process.pid) this.#kill(pid, signal);
    }
  }

  #kill(target: number, signal: NodeJS.Signals): void {
    try {
      process.kill(target, signal);
    } catch (err) {
      // ESRCH: already gone, which is what we wanted. EPERM: not ours to signal (a setuid helper).
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ESRCH" && code !== "EPERM") {
        this.#reportError(`cannot send ${signal} to ${target}: ${String(err)}`);
      }
    }
  }
}
