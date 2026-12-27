// Which processes run inside a tmux session, from one run of ps — so that stopping a session TDZ
// started in tmux can end them as surely as stopping any other session does (the session host does
// the same for the commands it runs itself; see host/src/stopper.ts).
import { run } from "../child.ts";

/** pid → process group, for the processes of interest. Remembered between the steps of a stop: a pid is only trusted while ps still shows it in the same group. */
export type Tree = Map<number, number>;

const PS_TIMEOUT_MS = 2000;
// One -o per column: BSD ps (macOS) takes everything after the first "name=" in a single -o as that column's header.
const PS_ARGS = ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid=", "-o", "stat="];

type Table = Map<number, { ppid: number; pgid: number }>;

/** Every live process (zombies left out), or null when ps could not be run or we are not in its answer — a misread table must not pass for "nothing is running". */
async function processTable(env: NodeJS.ProcessEnv): Promise<Table | null> {
  const result = await run("ps", PS_ARGS, { env, timeoutMs: PS_TIMEOUT_MS });
  if (result.code !== 0) return null;
  const table: Table = new Map();
  for (const line of result.stdout.split("\n")) {
    const [pid, ppid, pgid, stat] = line.trim().split(/\s+/);
    const ids = [pid, ppid, pgid].map(Number);
    if (stat === undefined || !ids.every((id) => Number.isInteger(id) && id >= 0) || stat.includes("Z")) continue;
    table.set(ids[0]!, { ppid: ids[1]!, pgid: ids[2]! });
  }
  return table.has(process.pid) ? table : null;
}

/**
 * What is left of `known`, plus `roots`, plus everything below either. Null when the process
 * table could not be read.
 */
export async function growTree(known: Tree, roots: readonly number[], env: NodeJS.ProcessEnv): Promise<Tree | null> {
  const table = await processTable(env);
  if (!table) return null;
  const children = new Map<number, number[]>();
  for (const [pid, { ppid }] of table) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  const tree: Tree = new Map();
  const queue = [...roots.filter((pid) => table.has(pid)), ...[...known].filter(([pid, pgid]) => table.get(pid)?.pgid === pgid).map(([pid]) => pid)];
  for (let pid = queue.pop(); pid !== undefined; pid = queue.pop()) {
    if (tree.has(pid) || pid <= 1 || pid === process.pid) continue;
    tree.set(pid, table.get(pid)!.pgid);
    queue.push(...(children.get(pid) ?? []));
  }
  return tree;
}

export function signalTree(tree: Tree, signal: NodeJS.Signals): void {
  for (const pid of tree.keys()) {
    try {
      process.kill(pid, signal);
    } catch {
      // already gone, or not ours to signal
    }
  }
}
