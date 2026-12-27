// The point of the detached host: the server can die in any way and the session carries on.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { connectHost, isAlive } from "../src/client.ts";
import type { HostState } from "../src/protocol.ts";
import { Recorder, Sandbox, replay, takeSnapshot, visibleText, waitFor } from "../test-support/harness.ts";

const LAUNCHER = fileURLToPath(new URL("../test-support/launcher.ts", import.meta.url));

test("the host survives its launcher being killed with SIGKILL along with its whole process group", async (t) => {
  const sandbox = new Sandbox(t);
  const meta = sandbox.meta("s", { file: "/bin/sh", args: ["-c", 'echo ready; while read line; do echo "got:$line"; done'] });

  // The launcher gets its own process group, as a server started from a terminal would have;
  // killing the group is what closing that terminal amounts to.
  const launcher = spawn(process.execPath, [LAUNCHER, sandbox.sessionDir("s"), JSON.stringify(meta)], {
    detached: true,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const launcherPid = launcher.pid as number;
  sandbox.track(launcherPid);
  let printed = "";
  launcher.stdout.on("data", (chunk: Buffer) => (printed += chunk.toString()));
  await waitFor("the launcher to report the host", () => printed.includes("\n"));
  const state = JSON.parse(printed) as HostState;
  sandbox.track(state.hostPid);
  sandbox.track(state.childPid as number);

  const launcherGone = once(launcher, "exit");
  process.kill(-launcherPid, "SIGKILL");
  await launcherGone;
  assert.equal(isAlive(launcherPid), false);
  await new Promise((done) => setTimeout(done, 300));
  assert.ok(isAlive(state.hostPid), "the host is still running");
  assert.ok(isAlive(state.childPid as number), "the command is still running");

  // A new process (this one) can attach, see the screen, and type.
  const connection = await connectHost(meta.socketPath);
  t.after(() => connection.close());
  assert.equal(connection.state.status, "running");
  const snapshot = await takeSnapshot(connection);
  assert.match(visibleText(await replay(snapshot.cols, snapshot.rows, snapshot.data), snapshot.rows), /ready/);
  const output = new Recorder(connection);
  connection.input("still here\r");
  await waitFor("an answer from the surviving session", () => output.text().includes("got:still here"));
});
