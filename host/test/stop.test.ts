// Stopping a session: the polite escalation, the immediate kill, and the whole process group.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { isAlive, readState } from "../src/client.ts";
import type { HostConnection } from "../src/client.ts";
import { Sandbox, closed, takeSnapshot, waitFor } from "../test-support/harness.ts";

// The host reads this at start; it inherits our environment. Real steps are 3 s each.
// Timing checks below are lower bounds, or leave most of a step as slack: the machine may be busy.
const STEP_MS = 500;
process.env["TDZ_STOP_STEP_MS"] = String(STEP_MS);

/** The process group of a live process, by the same portable ps the host uses. */
function processGroupOf(pid: number): number {
  return Number(execFileSync("ps", ["-o", "pgid=", "-p", String(pid)]).toString());
}

/** Pids a test program printed as "name=123". */
function printedPid(screen: string, name: string): number {
  const pid = Number(new RegExp(`${name}=(\\d+)`).exec(screen)?.[1]);
  assert.ok(pid > 1, `the program printed ${name}=<pid>`);
  return pid;
}

const BASH = ["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash", "/opt/homebrew/bin/bash"].find((path) => existsSync(path));

// What the server really runs: an interactive shell with the command as a job in its own process
// group. The job here shrugs off the polite signals, and so does the sleep it started.
const STUBBORN_JOB = `sh -c 'trap "" HUP TERM; sleep 60 & echo "job=$$ child=$!"; echo armed; wait'; echo done`;

test("stop now reaches a job that an interactive shell put in its own process group", { skip: !BASH && "bash is not installed" }, async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.launch("s", { file: BASH as string, args: ["-i", "-c", STUBBORN_JOB] });
  const connection = await sandbox.connect(session);
  const screen = await shows(connection, "armed");
  const job = printedPid(screen, "job");
  const child = printedPid(screen, "child");
  sandbox.track(job);
  sandbox.track(child);
  assert.notEqual(processGroupOf(job), session.state.childPid, "the job is not in the shell's process group");

  const end = closed(connection);
  connection.stop("now");
  assert.equal((await end).signal, "SIGKILL");
  await waitFor("the job and its child to be gone", () => !isAlive(job) && !isAlive(child), 3000);
});

test("polite stop works through such a job step by step and ends it with SIGKILL", { skip: !BASH && "bash is not installed" }, async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.launch("s", { file: BASH as string, args: ["-i", "-c", STUBBORN_JOB] });
  const connection = await sandbox.connect(session);
  const screen = await shows(connection, "armed");
  const job = printedPid(screen, "job");
  const child = printedPid(screen, "child");
  sandbox.track(job);
  sandbox.track(child);

  const end = closed(connection);
  const started = Date.now();
  connection.stop("polite");
  // The shell obeys the hang-up, so the session is over for viewers well before the job is.
  assert.equal((await end).signal, "SIGHUP");
  assert.ok(isAlive(job) && isAlive(child), "the job outlived the shell");
  // The job ignores HUP and TERM, so it lasts until the final step and no longer.
  await waitFor("the job and its child to be killed", () => !isAlive(job) && !isAlive(child), STEP_MS * 2 + 3000);
  assert.ok(Date.now() - started >= STEP_MS * 2 - 20, "the polite steps were given their time");
  await waitFor("the host to leave once it is done", () => !isAlive(session.state.hostPid), 3000);
});

test("stop reaches a background job that plain sh put in its own process group", async (t) => {
  const sandbox = new Sandbox(t);
  // set -m: job control, so the background job gets a group of its own.
  const session = await sandbox.sh("s", `set -m; sh -c 'trap "" HUP TERM; exec sleep 60' & echo "job=$!"; echo armed; wait`);
  const connection = await sandbox.connect(session);
  const job = printedPid(await shows(connection, "armed"), "job");
  sandbox.track(job);
  if (processGroupOf(job) === session.state.childPid) {
    t.skip("this sh has no job control without being interactive");
    return;
  }
  const end = closed(connection);
  connection.stop("now");
  await end;
  await waitFor("the job to be gone", () => !isAlive(job), 3000);
});

test("a command that exits by itself leaves what it started alone", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", `(trap "" HUP; exec sleep 60) & echo "left=$!"; read go`);
  const connection = await sandbox.connect(session);
  const left = printedPid(await shows(connection, "left="), "left");
  sandbox.track(left);
  const end = closed(connection);
  connection.input("\r");
  assert.equal((await end).exitCode, 0);
  await waitFor("the host to leave", () => !isAlive(session.state.hostPid), 3000);
  assert.ok(isAlive(left), "the background process was not hunted down");
});

/** Waits until the session's screen shows `text` (the program has got as far as printing it). */
async function shows(connection: HostConnection, text: string): Promise<string> {
  return waitFor(`"${text}" on the screen`, async () => {
    const { data } = await takeSnapshot(connection);
    return data.includes(text) ? data : null;
  });
}

test("polite stop ends an ordinary program with the hang-up signal", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", "echo armed; exec sleep 60");
  const connection = await sandbox.connect(session);
  await shows(connection, "armed");
  const end = closed(connection);
  connection.stop("polite");
  const last = await end;
  assert.equal(last.signal, "SIGHUP");
  assert.equal(last.exitCode, null);
});

test("polite stop escalates to SIGTERM for a program that ignores the hang-up", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", "trap '' HUP; echo armed; exec sleep 60");
  const connection = await sandbox.connect(session);
  await shows(connection, "armed");
  const end = closed(connection);
  const started = Date.now();
  connection.stop("polite");
  const last = await end;
  assert.equal(last.signal, "SIGTERM");
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= STEP_MS - 20, `SIGTERM came after one step (took ${elapsed} ms)`);
});

test("polite stop ends in SIGKILL for a program that ignores SIGHUP and SIGTERM; asking twice does not restart the clock", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", "trap '' HUP TERM; echo armed; exec sleep 60");
  const connection = await sandbox.connect(session);
  await shows(connection, "armed");
  const end = closed(connection);
  const started = Date.now();
  connection.stop("polite");
  setTimeout(() => connection.stop("polite"), STEP_MS * 1.5);
  const last = await end;
  assert.equal(last.signal, "SIGKILL");
  const elapsed = Date.now() - started;
  // Had the second request restarted the clock, the kill would have come at 3.5 steps.
  assert.ok(elapsed >= STEP_MS * 2 - 20 && elapsed < STEP_MS * 3.5 - 20, `SIGKILL came after two steps (took ${elapsed} ms)`);
  assert.equal(readState(session.dir)?.signal, "SIGKILL");
});

test("stop now kills at once, also in the middle of a polite stop", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", "trap '' HUP TERM; echo armed; exec sleep 60");
  const connection = await sandbox.connect(session);
  await shows(connection, "armed");
  const end = closed(connection);
  const started = Date.now();
  connection.stop("polite");
  connection.stop("now");
  const last = await end;
  assert.equal(last.signal, "SIGKILL");
  assert.ok(Date.now() - started < STEP_MS * 2 - 20, "did not wait for the escalation");
});

test("stop takes the whole process group: children die too, even one that ignores the hang-up", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh(
    "s",
    "sleep 60 & echo \"plain=$!\"; (trap '' HUP; exec sleep 60) & echo \"stubborn=$!\"; echo armed; wait",
  );
  const connection = await sandbox.connect(session);
  const screen = await shows(connection, "armed");
  const plain = Number(/plain=(\d+)/.exec(screen)?.[1]);
  const stubborn = Number(/stubborn=(\d+)/.exec(screen)?.[1]);
  sandbox.track(plain);
  sandbox.track(stubborn);
  assert.ok(isAlive(plain) && isAlive(stubborn));

  const end = closed(connection);
  connection.stop("polite");
  await end;
  await waitFor("both children to be gone", () => !isAlive(plain) && !isAlive(stubborn), 3000);
});

test("SIGTERM to the host stops the command first and leaves a proper final state; SIGHUP is ignored", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", "echo armed; exec sleep 60");
  const connection = await sandbox.connect(session);
  await shows(connection, "armed");

  process.kill(session.state.hostPid, "SIGHUP");
  await new Promise((done) => setTimeout(done, 200));
  assert.ok(isAlive(session.state.hostPid) && isAlive(session.state.childPid as number));
  assert.equal(connection.state.status, "running");

  const end = closed(connection);
  process.kill(session.state.hostPid, "SIGTERM");
  const last = await end;
  assert.equal(last.status, "exited");
  assert.equal(last.signal, "SIGHUP");
  assert.deepEqual(readState(session.dir), last);
  await waitFor("host and command to be gone", () => !isAlive(session.state.hostPid) && !isAlive(session.state.childPid as number), 3000);
});
