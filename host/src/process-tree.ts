// Who descends from whom, from one run of ps. No /proc: this has to work on macOS too.

import { spawnSync } from "node:child_process";

export type ProcessInfo = { ppid: number; pgid: number };
/** Live processes by pid. */
export type ProcessTable = Map<number, ProcessInfo>;

/** ps is given this long; a stop must not hang on it. */
const PS_TIMEOUT_MS = 2000;

// One -o per column: BSD ps (macOS) takes everything after the first "name=" in a single -o as
// that column's header.
const PS_ARGS = ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid=", "-o", "stat="];

/**
 * Every live process on the machine (zombies left out), or null if ps could not be run or its
 * output is not what we expect. The check for "what we expect" is that we find ourselves in it:
 * callers fall back to something cruder on null, and a misread table must not pass for "nothing
 * is running".
 */
export function listProcesses(): ProcessTable | null {
  const result = spawnSync("ps", PS_ARGS, { encoding: "utf8", timeout: PS_TIMEOUT_MS });
  if (result.error || result.status !== 0) return null;
  const table: ProcessTable = new Map();
  for (const line of result.stdout.split("\n")) {
    const [pid, ppid, pgid, stat] = line.trim().split(/\s+/).map((field, index) => (index < 3 ? Number(field) : field)) as
      [number?, number?, number?, string?];
    if (!isId(pid) || !isId(ppid) || !isId(pgid) || typeof stat !== "string") continue;
    // Only "Z" for zombie is relied on; the rest of the state letters differ between systems.
    if (!stat.includes("Z")) table.set(pid, { ppid, pgid });
  }
  return table.has(process.pid) ? table : null;
}

function isId(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value >= 0;
}

/** The given processes that are in the table, plus everything below them. */
export function withDescendants(table: ProcessTable, roots: Iterable<number>): Set<number> {
  const children = new Map<number, number[]>();
  for (const [pid, { ppid }] of table) {
    const siblings = children.get(ppid);
    if (siblings) siblings.push(pid);
    else children.set(ppid, [pid]);
  }
  const found = new Set<number>();
  const queue = [...roots].filter((pid) => table.has(pid));
  for (let pid = queue.pop(); pid !== undefined; pid = queue.pop()) {
    if (found.has(pid)) continue;
    found.add(pid);
    queue.push(...(children.get(pid) ?? []));
  }
  return found;
}
