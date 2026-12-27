// Things that must not hurt a session: a full log, clients that misbehave, output faster than
// anything can take it.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import type { Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { isAlive, readFinalSnapshot } from "../src/client.ts";
import { encodeFrame, encodeJsonFrame } from "../src/frames.ts";
import {
  C_INPUT, C_RESIZE, C_SNAPSHOT, FRAME_HEADER_BYTES, HOST_LOG_FILE, LOG_FILE, LOG_FILE_OLD, MAX_FRAME_BYTES,
} from "../src/protocol.ts";
import { Recorder, Sandbox, closed, replay, takeSnapshot, waitFor } from "../test-support/harness.ts";
import type { Session } from "../test-support/harness.ts";

// The host reads this at start; it inherits our environment. The real threshold is 16 MB.
const ROTATE_BYTES = 64 * 1024;
process.env["TDZ_LOG_ROTATE_BYTES"] = String(ROTATE_BYTES);

/** A bare socket to the host, for sending things the client library never would. */
async function rawConnection(session: Session): Promise<{ socket: Socket; ended: Promise<void> }> {
  const socket = createConnection(session.meta.socketPath);
  const ended = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  socket.on("error", () => {});
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  return { socket, ended };
}

function header(type: number, length: number): Buffer {
  const bytes = Buffer.alloc(FRAME_HEADER_BYTES);
  bytes.writeUInt8(type, 0);
  bytes.writeUInt32BE(length, 1);
  return bytes;
}

test("output.log is rotated to output.log.1 and nothing around the rotation is lost", async (t) => {
  const sandbox = new Sandbox(t);
  // About 2.7 MB: enough for several rotations even when the log writes in its largest batches.
  const last = 400_000;
  const session = await sandbox.sh("s", `read go; seq -f %.0f 1 ${last}; echo THE-END`);
  const connection = await sandbox.connect(session);
  const end = closed(connection);
  connection.input("\r");
  await end;

  const current = readFileSync(join(session.dir, LOG_FILE));
  const old = readFileSync(join(session.dir, LOG_FILE_OLD));
  assert.ok(old.length >= ROTATE_BYTES, "the old part was filled up to the threshold");
  assert.ok(current.length > 0);
  // One old part is kept, so the two files hold the most recent stretch of output, unbroken.
  let expected = "";
  for (let i = 1; i <= last; i++) expected += `${i}\r\n`;
  expected += "THE-END\r\n";
  const kept = Buffer.concat([old, current]).toString();
  assert.ok(kept.length < expected.length, "earlier parts were dropped");
  assert.ok(expected.endsWith(kept), "old + current is a contiguous tail of the output");
});

test("the end of a burst of output is not lost when the command exits right after it", async (t) => {
  const sandbox = new Sandbox(t);
  // Several at once, so the hosts compete for the processor while they read.
  const sessions = await Promise.all(
    ["a", "b", "c", "d"].map((name) => sandbox.sh(name, "read go; seq 1 60000; echo THE-END")),
  );
  const ends = await Promise.all(sessions.map(async (session) => {
    const connection = await sandbox.connect(session);
    const end = closed(connection);
    connection.input("\r");
    return end;
  }));
  for (const [index, session] of sessions.entries()) {
    assert.equal((await ends[index])?.lastLine, "THE-END");
    const kept = Buffer.concat([readFileSync(join(session.dir, LOG_FILE_OLD)), readFileSync(join(session.dir, LOG_FILE))]);
    assert.ok(kept.toString().endsWith("59999\r\n60000\r\nTHE-END\r\n"), `session ${session.meta.id} kept its last lines`);
    const final = readFinalSnapshot(session.dir);
    assert.ok(final?.data.includes("THE-END"));
  }
});

test("garbage, oversize frames, bad requests and half frames cost only the connection that sent them", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("s", 'while read line; do echo "got:$line"; done');
  const good = await sandbox.connect(session);
  const output = new Recorder(good);

  const offences: Array<[string, Buffer]> = [
    ["random bytes", Buffer.from("GET / HTTP/1.1\r\nHost: example\r\n\r\n" + "\xff".repeat(64), "latin1")],
    ["a frame announcing more than the limit", header(C_INPUT, MAX_FRAME_BYTES + 1)],
    ["a resize that is not JSON", encodeFrame(C_RESIZE, "{cols:")],
    ["a resize without numbers", encodeJsonFrame(C_RESIZE, { cols: "wide", rows: null })],
    ["a snapshot request without an id", encodeJsonFrame(C_SNAPSHOT, {})],
  ];
  for (const [what, bytes] of offences) {
    const { socket, ended } = await rawConnection(session);
    socket.resume();
    socket.write(bytes);
    await Promise.race([ended, new Promise((_, reject) => setTimeout(() => reject(new Error(`host kept the connection after ${what}`)), 3000))]);
  }

  // Half a frame, then gone.
  const half = await rawConnection(session);
  half.socket.write(Buffer.concat([header(C_INPUT, 100), Buffer.from("only ten b")]));
  await new Promise((done) => setTimeout(done, 50));
  half.socket.destroy();
  await half.ended;

  // A frame type this host does not know is skipped; the connection stays usable.
  const newer = await rawConnection(session);
  let received = 0;
  newer.socket.on("data", (chunk: Buffer) => (received += chunk.length));
  newer.socket.write(encodeFrame(0x7a, "from the future"));
  newer.socket.write(encodeFrame(C_INPUT, "via-unknown\r"));
  await waitFor("input sent after an unknown frame", () => output.text().includes("got:via-unknown"));
  assert.ok(received > 0);
  newer.socket.destroy();

  // Through all of it the session and the well-behaved connection were untouched.
  assert.ok(isAlive(session.state.hostPid));
  good.input("fine\r");
  await waitFor("the good connection to keep working", () => output.text().includes("got:fine"));
  assert.equal(good.state.status, "running");
  assert.match(readFileSync(join(session.dir, HOST_LOG_FILE), "utf8"), /dropping a client/);
});

test("a flood of output with a client that never reads: memory stays bounded, others get everything, the end is not lost", async (t) => {
  const sandbox = new Sandbox(t);
  // ("-f %.0f": the seq of macOS writes 1000000 as 1e+06.)
  // About 32 MB, then an immediate exit: the worst case for losing the tail.
  const last = 4_000_000;
  const session = await sandbox.sh("s", `read go; seq -f %.0f 1 ${last}; echo THE-END`);
  const good = await sandbox.connect(session);
  const end = closed(good);
  let total = 0;
  let doubledReturns = 0;
  let lastByte = 0;
  let tail = "";
  good.onOutput((data) => {
    total += data.length;
    // The terminal of macOS sends the "\r" of a line end twice when its buffer fills up in the middle of it: counted apart.
    for (let at = data.indexOf(13); at !== -1; at = data.indexOf(13, at + 1)) if ((at === 0 ? lastByte : data[at - 1]) === 13) doubledReturns++;
    lastByte = data.at(-1) ?? lastByte;
    tail = (tail + data.toString("latin1")).slice(-64);
  });
  // Connected, greeted, and then never read from again.
  const stuck = await rawConnection(session);
  stuck.socket.pause();

  let peakRssKb = 0;
  const sampler = setInterval(() => {
    try {
      const rss = Number(execFileSync("ps", ["-o", "rss=", "-p", String(session.state.hostPid)]).toString());
      peakRssKb = Math.max(peakRssKb, rss);
    } catch {
      // the host has exited
    }
  }, 100);
  t.after(() => clearInterval(sampler));

  good.input("\r");
  const lastState = await end;
  clearInterval(sampler);

  assert.equal(lastState.exitCode, 0);
  assert.equal(lastState.lastLine, "THE-END");
  let expectedBytes = "THE-END\r\n".length + 2; // plus the echoed Enter
  for (let digits = 1, from = 1; from <= last; digits++, from *= 10) {
    expectedBytes += (Math.min(last, from * 10 - 1) - from + 1) * (digits + 2);
  }
  assert.equal(total - (process.platform === "darwin" ? doubledReturns : 0), expectedBytes, "the reading client received every byte");
  assert.ok(tail.endsWith(`${last}\r\nTHE-END\r\n`));

  const final = readFinalSnapshot(session.dir);
  assert.ok(final);
  const screen = await replay(final.cols, final.rows, final.data);
  assert.deepEqual(screen.lines.slice(-3), [String(last), "THE-END", ""]);
  const logSize = statSync(join(session.dir, LOG_FILE)).size + statSync(join(session.dir, LOG_FILE_OLD)).size;
  assert.ok(logSize > 0 && existsSync(join(session.dir, LOG_FILE_OLD)));

  assert.match(readFileSync(join(session.dir, HOST_LOG_FILE), "utf8"), /dropping a client: it is not reading fast enough/);
  assert.ok(peakRssKb > 0, "memory was sampled");
  assert.ok(peakRssKb < 400 * 1024, `host memory stayed bounded (peak ${Math.round(peakRssKb / 1024)} MB)`);
  stuck.socket.destroy();
});

test("a client that never reads does not hold up a fake agent's burst of output", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.agent("s", "claude");
  const good = await sandbox.connect(session);
  const output = new Recorder(good);
  const stuck = await rawConnection(session);
  stuck.socket.pause();
  await waitFor("the agent to draw itself", () => output.length > 0);

  const before = output.length;
  good.input("spam\r");
  // The agent may stop to ask permission before it gets to the burst; Enter says yes.
  const confirm = setInterval(() => good.input("\r"), 300);
  t.after(() => clearInterval(confirm));
  await waitFor("the burst", () => output.length > before + 100_000, 20_000);
  clearInterval(confirm);
  // Still responsive: a snapshot comes back promptly and the state keeps flowing.
  const snapshot = await takeSnapshot(good);
  assert.ok(snapshot.data.length > 0);
  assert.equal(good.state.status, "running");
  stuck.socket.destroy();
});
