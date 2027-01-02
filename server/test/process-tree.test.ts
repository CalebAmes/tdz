// What runs below a session's first process, told from the real process table.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { claudeRunsCommands } from "../src/tmux/process-tree.ts";
import { until } from "./helpers.ts";

test("a command of Claude Code's below a process is told by the snapshot of the shell in its command line; its other children are not one", async (t) => {
  const start = (script: string) => {
    const child = spawn("/bin/sh", ["-c", script], { stdio: "ignore", detached: true });
    t.after(() => process.kill(-child.pid!, "SIGKILL"));
    return child.pid!;
  };
  const without = start("sleep 30; exit");
  const withOne = start("/bin/sh -c ': /home/kai/.claude/shell-snapshots/snapshot-zsh-1-ab.sh; sleep 30; exit'; exit");
  await until(async () => (await claudeRunsCommands(withOne, process.env)) === true, "the command to be seen");
  assert.equal(await claudeRunsCommands(without, process.env), false);
  assert.equal(await claudeRunsCommands(2 ** 30, process.env), null, "gone: not known");
});
