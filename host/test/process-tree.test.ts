import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { listProcesses, withDescendants } from "../src/process-tree.ts";
import type { ProcessTable } from "../src/process-tree.ts";

test("the process table holds this process, its parent and a child it starts", async (t) => {
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  await once(child, "spawn");
  const table = listProcesses();
  assert.ok(table, "ps could be run and read");
  assert.equal(table.get(process.pid)?.ppid, process.ppid);
  assert.equal(table.get(child.pid as number)?.ppid, process.pid);
  assert.ok(withDescendants(table, [process.pid]).has(child.pid as number));
});

test("descendants are found through any depth, from several roots, without the roots' relatives", () => {
  const table: ProcessTable = new Map([
    [1, { ppid: 0, pgid: 1 }],
    [10, { ppid: 1, pgid: 10 }], // a shell
    [11, { ppid: 10, pgid: 11 }], // its job, own group
    [12, { ppid: 11, pgid: 11 }],
    [13, { ppid: 12, pgid: 13 }],
    [20, { ppid: 1, pgid: 20 }], // unrelated
    [21, { ppid: 20, pgid: 20 }],
    [30, { ppid: 1, pgid: 11 }], // an orphan we remembered
    [31, { ppid: 30, pgid: 11 }],
  ]);
  assert.deepEqual([...withDescendants(table, [10])].sort(), [10, 11, 12, 13]);
  assert.deepEqual([...withDescendants(table, [10, 30, 12])].sort(), [10, 11, 12, 13, 30, 31]);
  // A root that no longer exists contributes nothing.
  assert.deepEqual([...withDescendants(table, [99])], []);
});
