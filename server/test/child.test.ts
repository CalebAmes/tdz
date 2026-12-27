// Helper programs: output, deadlines, caps — and that none of it can hang the caller.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { run } from "../src/child.ts";

const env = process.env;

/** No such process any more — or only its entry, waiting to be collected (some containers' init never does). */
function isGone(pid: number): boolean {
  const stat = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  return stat === "" || stat.includes("Z");
}

test("a program's output and exit code come back; arguments reach it exactly as given", async () => {
  const result = await run("/bin/sh", ["-c", 'printf "%s|" "$@"; echo err >&2; exit 3', "sh", "a b", "$HOME", "it's", "-x"], { env, timeoutMs: 5000 });
  assert.deepEqual(result, { code: 3, stdout: "a b|$HOME|it's|-x|", stderr: "err\n", truncated: false, problem: null });
});

test("a program that does not exist, or cannot be started at all, is a problem and not a crash", async () => {
  const missing = await run("/nonexistent/program", [], { env, timeoutMs: 5000 });
  assert.deepEqual([missing.code, missing.problem], [null, "was not found"]);
  const nul = await run("/bin/sh", ["-c", "true", "a\0b"], { env, timeoutMs: 5000 });
  assert.equal(nul.code, null);
  assert.match(nul.problem ?? "", /could not be started/);
});

test("a program that hangs is killed at the deadline, with everything it started", async () => {
  const started = Date.now();
  // the shell starts a child of its own and waits for it; both must be gone afterwards
  const result = await run("/bin/sh", ["-c", "echo $$; sleep 30 & echo $!; wait"], { env, timeoutMs: 300 });
  assert.ok(Date.now() - started < 3000, "did not wait for the sleep");
  assert.deepEqual([result.code, result.problem], [null, "timed out after 0.3 s"]);
  const pids = result.stdout.trim().split("\n").map(Number);
  assert.equal(pids.length, 2);
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (const pid of pids) assert.ok(isGone(pid), `process ${pid} is still there`);
});

test("something left running that holds the output open does not hold up the answer", async () => {
  const started = Date.now();
  const result = await run("/bin/sh", ["-c", "(sleep 3 &) ; echo done"], { env, timeoutMs: 10_000 });
  assert.deepEqual([result.code, result.stdout, result.problem], [0, "done\n", null]);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test("output beyond the cap is dropped and said to be cut off", async () => {
  const result = await run("/bin/sh", ["-c", "head -c 100000 /dev/zero | tr '\\0' x"], { env, timeoutMs: 5000, maxBytes: 1000 });
  assert.deepEqual([result.code, result.stdout.length, result.truncated], [0, 1000, true]);
});
