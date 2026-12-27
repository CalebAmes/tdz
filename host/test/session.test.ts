// A session from launch to exit: state, input, resize, several connections, terminal queries, and
// what is left on disk afterwards.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { LaunchError, connectHost, isAlive, launchHost, readFinalSnapshot, readState } from "../src/client.ts";
import type { HostState } from "../src/protocol.ts";
import { Recorder, Sandbox, closed, readLog, replay, takeSnapshot, visibleText, waitFor } from "../test-support/harness.ts";

test("launch runs the command in a pty and reports its state", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", 'echo "tty: $(tty)"; echo "term: $TERM"; echo "dir: $PWD"; echo "var: $MARK"; sleep 60', {
    env: { MARK: "from-meta" },
  });

  assert.equal(session.state.id, "s");
  assert.equal(session.state.status, "running");
  assert.equal(session.state.error, null);
  assert.deepEqual([session.state.cols, session.state.rows], [80, 24]);
  assert.ok(session.state.childPid && isAlive(session.state.childPid));
  assert.ok(isAlive(session.state.hostPid));
  assert.notEqual(session.state.hostPid, process.pid);

  const connection = await sandbox.connect(session);
  assert.equal(connection.state.hostPid, session.state.hostPid);
  const states: HostState[] = [];
  connection.onState((state) => states.push(state));
  const screen = await waitFor("the command's output", async () => {
    const snapshot = await takeSnapshot(connection);
    const text = visibleText(await replay(snapshot.cols, snapshot.rows, snapshot.data), snapshot.rows);
    return text.includes("var:") ? text : null;
  });
  assert.match(screen, /tty: \/dev\//);
  assert.match(screen, /term: xterm-256color/);
  assert.ok(screen.includes(`dir: ${sandbox.root}`));
  assert.match(screen, /var: from-meta/);

  // Output is followed, within about a second, by a state with the time and the last line.
  const reported = await waitFor("a state update after output", () => states.at(-1) ?? connection.state.lastOutputAt);
  assert.ok(reported);
  await waitFor("lastLine in the state", () => connection.state.lastLine === "var: from-meta");
  assert.ok(connection.state.lastOutputAt && !Number.isNaN(Date.parse(connection.state.lastOutputAt)));

  const onDisk = await waitFor("state.json", () => readState(session.dir));
  assert.equal(onDisk.status, "running");
  assert.equal(onDisk.childPid, session.state.childPid);
});

test("input reaches the program and its answer comes back", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", 'while read line; do echo "got:$line"; done');
  const connection = await sandbox.connect(session);
  const output = new Recorder(connection);
  connection.input("ping\r");
  await waitFor("the echo of a string", () => output.text().includes("got:ping"));
  connection.input(new TextEncoder().encode("héllo 日本\r"));
  await waitFor("the echo of bytes", () => output.text().includes("got:héllo 日本"));
});

test("a paste larger than one input frame arrives whole", async (t) => {
  const sandbox = new Sandbox(t);
  // Raw mode: no line-length limit and no echo to wade through.
  const session = await sandbox.launch("s", {
    file: process.execPath,
    args: ["-e", `process.stdin.setRawMode(true); let n = 0;
      process.stdin.on("data", (d) => { n += d.length; if (d.includes(33)) console.log("bytes:" + n); });
      console.log("ready");`],
  });
  const connection = await sandbox.connect(session);
  const output = new Recorder(connection);
  await waitFor("the program to be ready", async () => (await takeSnapshot(connection)).data.includes("ready"));
  connection.input("x".repeat(700_000) + "!");
  await waitFor("the byte count", () => output.text().includes("bytes:700001"), 20_000);
});

test("resize reaches the program, the state and every connection; same size is a no-op", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", 'while read line; do stty size; done');
  const first = await sandbox.connect(session);
  const second = await sandbox.connect(session);
  const output = new Recorder(first);
  const seenByFirst: HostState[] = [];
  const seenBySecond: HostState[] = [];
  first.onState((state) => seenByFirst.push(state));
  second.onState((state) => seenBySecond.push(state));

  first.resize(100, 30);
  await waitFor("the new size on both connections", () => second.state.cols === 100 && first.state.cols === 100);
  assert.deepEqual([second.state.cols, second.state.rows], [100, 30]);
  first.input("\r");
  await waitFor("stty to print the new size", () => output.text().includes("30 100"));
  assert.equal((await takeSnapshot(second)).cols, 100);

  // Out-of-range sizes are clamped, not obeyed and not an error.
  second.resize(100_000, 0);
  await waitFor("the clamped size", () => first.state.cols === 500 && first.state.rows === 1);

  // Asking for the size it already has changes nothing and tells nobody.
  first.resize(100, 30);
  await waitFor("the size to change back", () => second.state.cols === 100 && second.state.rows === 30);
  const before = [seenByFirst.length, seenBySecond.length];
  first.resize(100, 30);
  first.input("\r");
  await waitFor("stty to answer again", () => output.text().split("30 100").length > 2);
  assert.deepEqual([seenByFirst.length, seenBySecond.length], before);
  await waitFor("the size in state.json", () => readState(session.dir)?.cols === 100, 8000);
});

test("two connections see the same output and either can type", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", 'while read line; do echo "got:$line"; done');
  const first = await sandbox.connect(session);
  const second = await sandbox.connect(session);
  const seenByFirst = new Recorder(first);
  const seenBySecond = new Recorder(second);
  first.input("from-first\r");
  second.input("from-second\r");
  await waitFor("both answers on both connections", () =>
    [seenByFirst, seenBySecond].every((seen) => seen.text().includes("got:from-first") && seen.text().includes("got:from-second")));
  assert.deepEqual(seenByFirst.bytes(), seenBySecond.bytes());

  // One viewer leaving does not disturb the other.
  first.close();
  second.input("still-here\r");
  await waitFor("an answer after the other connection left", () => seenBySecond.text().includes("got:still-here"));
});

test("terminal queries get exactly one answer from the host, with no viewer attached", async (t) => {
  const sandbox = new Sandbox(t);
  // Asks for the cursor position and the background colour, then prints what came back.
  const session = await sandbox.launch("s", {
    file: process.execPath,
    args: ["-e", `process.stdin.setRawMode(true); let got = "";
      process.stdin.on("data", (d) => { got += d; });
      process.stdout.write("ab\\x1b[6n\\x1b]11;?\\x07");
      setTimeout(() => { console.log("REPLY:" + JSON.stringify(got)); process.exit(0); }, 700);`],
  });
  await waitFor("the program to finish", () => readState(session.dir)?.status === "exited");
  const reply = /REPLY:(".*")/.exec(readLog(session).toString());
  assert.ok(reply?.[1], "the program printed what it received");
  assert.equal(JSON.parse(reply[1]), "\x1b[1;3R\x1b]11;rgb:0a0a/0a0a/1212\x1b\\");
});

test("lastLine is the last line that says something, without the frame around it", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", "printf '╭────────╮\\n│ Proceed? │\\n╰────────╯\\n\\n'; sleep 60");
  const connection = await sandbox.connect(session);
  await waitFor("lastLine in the state", () => connection.state.lastLine === "Proceed?");
});

test("exit: code, final state to viewers, files left behind, and the host itself goes away", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.agent("s", "claude");
  const connection = await sandbox.connect(session);
  const output = new Recorder(connection);
  const states: HostState[] = [];
  connection.onState((state) => states.push(state));
  const end = closed(connection);
  await waitFor("the agent to draw itself", () => output.length > 0);
  connection.input("please exit 7\r");
  // The agent may stop to ask permission for a tool call on the way; Enter says yes.
  const confirm = setInterval(() => connection.input("\r"), 250);
  t.after(() => clearInterval(confirm));

  const last = await end;
  clearInterval(confirm);
  assert.equal(last.status, "exited");
  assert.equal(last.exitCode, 7);
  assert.equal(last.signal, null);
  assert.ok(last.exitedAt);
  // The exited state arrived as a state frame before the close.
  assert.equal(states.at(-1)?.status, "exited");

  assert.deepEqual(readState(session.dir), last);
  const final = readFinalSnapshot(session.dir);
  assert.ok(final);
  assert.deepEqual(await replay(final.cols, final.rows, final.data), await replay(80, 24, readLog(session)));
  assert.equal(existsSync(session.meta.socketPath), false, "socket file removed");
  await assert.rejects(connectHost(session.meta.socketPath));
  await waitFor("the host process to exit", () => !isAlive(session.state.hostPid), 3000);
});

test("a command killed from outside is reported with the signal's name", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", "sleep 60");
  const connection = await sandbox.connect(session);
  const end = closed(connection);
  process.kill(session.state.childPid as number, "SIGKILL");
  const last = await end;
  assert.equal(last.status, "exited");
  assert.equal(last.signal, "SIGKILL");
  assert.equal(last.exitCode, null);
  assert.equal(readState(session.dir)?.signal, "SIGKILL");
});

test("a command that cannot be started is a launch error with the reason", async (t) => {
  const sandbox = new Sandbox(t);
  const cases = [
    { name: "nofile", command: { file: "/nonexistent/agent" }, reason: /not an executable file: \/nonexistent\/agent/ },
    { name: "nopath", command: { file: "no-such-agent-anywhere" }, reason: /command not found on PATH: no-such-agent-anywhere/ },
    { name: "nocwd", command: { file: "/bin/sh", cwd: "/nonexistent/folder" }, reason: /working directory does not exist: \/nonexistent\/folder/ },
  ];
  for (const { name, command, reason } of cases) {
    const meta = sandbox.meta(name, command);
    await assert.rejects(launchHost(sandbox.sessionDir(name), meta), (err: unknown) => {
      assert.ok(err instanceof LaunchError);
      assert.match(err.message, reason);
      assert.equal(err.state?.status, "exited");
      return true;
    });
    const state = readState(sandbox.sessionDir(name));
    assert.equal(state?.status, "exited");
    assert.equal(state?.childPid, null);
    assert.equal(state?.exitCode, null);
    assert.match(state?.error ?? "", reason);
    await waitFor("the failed host to exit", () => !isAlive(state?.hostPid ?? 0), 3000);
    assert.equal(existsSync(meta.socketPath), false);
  }
});

test("a command that finishes at once still launches cleanly", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", "echo done; exit 3");
  // Depending on timing the launch saw it running or already exited; either way it ends like this:
  const state = await waitFor("the exited state", () => {
    const onDisk = readState(session.dir);
    return onDisk?.status === "exited" ? onDisk : null;
  });
  assert.equal(session.state.error, null);
  assert.equal(state.exitCode, 3);
  assert.equal(state.lastLine, "done");
});

test("a second host for a session that is still alive refuses to start", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", 'while read line; do echo "got:$line"; done');
  await assert.rejects(launchHost(session.dir, session.meta), /already serving/);
  // The first one is untouched.
  const connection = await sandbox.connect(session);
  assert.equal(connection.state.hostPid, session.state.hostPid);
  const output = new Recorder(connection);
  connection.input("alive\r");
  await waitFor("the original session to answer", () => output.text().includes("got:alive"));
});
