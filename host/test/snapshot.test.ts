// The reason the host exists: a viewer attaching at any moment gets exactly the current screen, and
// what follows the snapshot on its connection continues from exactly there.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFinalSnapshot } from "../src/client.ts";
import {
  Recorder, Sandbox, assertProbeMatchesLog, closed, probe, readLog, replay, takeSnapshot, visibleText, waitFor,
} from "../test-support/harness.ts";
import type { Probe } from "../test-support/harness.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

test("snapshot of a plain shell session reproduces the screen, colours' text and cursor included", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.launch("s", { file: "/bin/sh", env: { PS1: "tdz$ " } });
  const connection = await sandbox.connect(session);
  const output = new Recorder(connection);
  const end = closed(connection);
  // Typing before the first prompt would put the output on the prompt's line.
  await waitFor("the prompt", async () => (await takeSnapshot(connection)).data.includes("tdz$ "));
  connection.input("printf '\\033[1;31mred\\033[0m plain\\n'; seq 1 60; printf 'no newline'\r");
  await waitFor("the commands to run", () => output.text().includes("no newlinetdz$ "));

  const taken = await probe(connection);
  const screen = await replay(taken.snapshot.cols, taken.snapshot.rows, taken.snapshot.data);
  assert.ok(visibleText(screen, 24).endsWith("60\nno newlinetdz$"));
  assert.ok(screen.lines.includes("red plain"), "scrollback is part of the snapshot");
  assert.equal(screen.cursor.x, "no newlinetdz$ ".length);
  assert.match(taken.snapshot.data, /\x1b\[[0-9;]*31[;m]/, "colours are kept");

  // More output after the snapshot, then the end of the session, then compare with the log.
  connection.input("echo after-the-snapshot\r");
  await waitFor("later output", () => taken.after.text().includes("after-the-snapshot"));
  connection.stop("now");
  await end;
  await assertProbeMatchesLog(taken, readLog(session));
});

for (const flavour of ["claude", "codex", "opencode"] as const) {
  test(`snapshot of ${flavour} in the middle of its UI reproduces the screen`, async (t) => {
    const sandbox = new Sandbox(t);
    const session = await sandbox.agent("s", flavour);
    const connection = await sandbox.connect(session);
    const output = new Recorder(connection);
    const end = closed(connection);
    await waitFor("the agent to draw itself", () => output.length > 0);
    await sleep(300);
    const beforePrompt = output.length;
    connection.input("hello unicode danger\r");
    await waitFor("an answer", () => output.length > beforePrompt + 2000);
    await sleep(300);

    // Several snapshots, the agent repainting in between (spinners, the permission dialog).
    const probes: Probe[] = [await probe(connection)];
    connection.input("\r");
    await sleep(300);
    probes.push(await probe(connection));

    const first = probes[0] as Probe;
    const screen = await replay(first.snapshot.cols, first.snapshot.rows, first.snapshot.data);
    assert.ok(visibleText(screen, 24).trim().length > 200, "the snapshot shows a full screen of UI");
    // opencode draws on the alternate screen; the inline agents must not be on it.
    assert.equal(screen.alternateScreen, flavour === "opencode");

    connection.stop("now");
    await end;
    const log = readLog(session);
    for (const taken of probes) await assertProbeMatchesLog(taken, log);

    // The screen kept for after the exit is the same final screen.
    const final = readFinalSnapshot(session.dir);
    assert.ok(final);
    assert.deepEqual(await replay(final.cols, final.rows, final.data), await replay(80, 24, log));
  });
}

test("modes the serializer leaves out are carried by the snapshot: hidden cursor, mouse encoding", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", "printf '\\033[?25l\\033[?1000h\\033[?1006h\\033[?2004hready'; sleep 60");
  const connection = await sandbox.connect(session);
  const snapshot = await waitFor("the program's output", async () => {
    const taken = await takeSnapshot(connection);
    return taken.data.includes("ready") ? taken : null;
  });
  for (const mode of ["?25l", "?1000h", "?1006h", "?2004h"]) {
    assert.ok(snapshot.data.includes(`\x1b[${mode}`), `snapshot sets ${mode}`);
  }
});

test("modes switched back off are not in the snapshot", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", "printf '\\033[?25l\\033[?1006h\\033[?25h\\033[?1006lready'; sleep 60");
  const connection = await sandbox.connect(session);
  const snapshot = await waitFor("the program's output", async () => {
    const taken = await takeSnapshot(connection);
    return taken.data.includes("ready") ? taken : null;
  });
  assert.ok(!snapshot.data.includes("\x1b[?25l"));
  assert.ok(!snapshot.data.includes("\x1b[?1006h"));
});

test("ordering under load: snapshots taken mid-stream line up exactly with the output around them", async (t) => {
  const sandbox = new Sandbox(t);
  // Waits for Enter, then prints 300000 numbered lines as fast as it can.
  const session = await sandbox.sh("s", "read go; seq 1 300000; echo THE-END; sleep 60");
  const viewer = await sandbox.connect(session);
  const late = await sandbox.connect(session);
  const seenByViewer = new Recorder(viewer);
  const end = closed(late);

  viewer.input("\r");
  await waitFor("the stream to start", () => seenByViewer.length > 50_000);
  // Attach "late": three requests in a row, then more while the stream is still running.
  const pending = [probe(late), probe(late), probe(late)];
  for (let i = 0; i < 4; i++) {
    await sleep(40);
    pending.push(probe(late));
  }
  const probes = await Promise.all(pending);
  await waitFor("the stream to finish", () => seenByViewer.text().endsWith("THE-END\r\n"), 30_000);
  late.stop("now");
  await end;

  const log = readLog(session);
  assert.ok(log.toString().endsWith("300000\r\nTHE-END\r\n"), "the log is complete");
  const midStream = probes.filter((taken) => taken.after.length > 0 && !taken.snapshot.data.includes("THE-END"));
  assert.ok(midStream.length > 0, "at least one snapshot was taken while output was streaming");
  for (const taken of probes) await assertProbeMatchesLog(taken, log);
});

test("multi-byte characters survive: a few hundred KB of CJK and emoji arrive byte for byte", async (t) => {
  const sandbox = new Sandbox(t);
  const line = (i: number) => `${i} 日本語のテキスト 東京 😀🎉👩‍💻 ✓ café ─│┌┐`;
  const count = 6000;
  // Written in odd-sized pieces so characters are split across writes, and so across pty reads.
  const session = await sandbox.launch("s", {
    file: process.execPath,
    args: ["-e", `const line = ${line.toString()};
      let text = ""; for (let i = 0; i < ${count}; i++) text += line(i) + "\\n";
      const bytes = Buffer.from(text);
      process.stdin.once("data", () => {
        for (let at = 0; at < bytes.length; at += 1021) process.stdout.write(bytes.subarray(at, at + 1021));
      });`],
  });
  let expectedText = "";
  for (let i = 0; i < count; i++) expectedText += line(i) + "\r\n";
  const expected = Buffer.from(expectedText);
  assert.ok(expected.length > 300_000);
  // When its buffer fills up in the middle of a line end, the terminal of macOS sends the "\r" twice. Harmless, and not ours.
  const oneReturn = (bytes: Buffer) => (process.platform === "darwin" ? Buffer.from(bytes.toString("latin1").replace(/\r+\n/g, "\r\n"), "latin1") : bytes);

  const connection = await sandbox.connect(session);
  const output = new Recorder(connection);
  connection.input("\r");
  await waitFor("all of the text", () => output.length >= expected.length && oneReturn(output.bytes()).subarray(-expected.length).equals(expected), 20_000);

  const taken = await probe(connection);
  const screen = await replay(taken.snapshot.cols, taken.snapshot.rows, taken.snapshot.data);
  assert.deepEqual(screen.lines.slice(-25, -1), Array.from({ length: 24 }, (_, i) => line(count - 24 + i)));
  assert.ok(!taken.snapshot.data.includes("\ufffd"), "no replacement characters in the snapshot");

  const end = closed(connection);
  connection.stop("now");
  await end;
  const log = readLog(session);
  assert.ok(oneReturn(log).subarray(-expected.length).equals(expected), "the log holds the exact bytes");
  await assertProbeMatchesLog(taken, log);
});
