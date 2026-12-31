// The emulator wrapper on its own, without a host process around it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Screen } from "../src/screen.ts";
import { repairIntensity } from "../src/sgr-repair.ts";
import { replay } from "../test-support/harness.ts";

/** A screen fed the given pieces (a number pair is a resize), and the replies it sent. */
async function screenAfter(cols: number, rows: number, ...steps: Array<string | [number, number]>): Promise<{ screen: Screen; replies: string[] }> {
  const replies: string[] = [];
  const screen = new Screen(cols, rows, (reply) => replies.push(reply));
  for (const step of steps) {
    if (typeof step === "string") screen.write(Buffer.from(step));
    else screen.resize(step[0], step[1]);
  }
  await new Promise<void>((done) => screen.whenParsed(done));
  return { screen, replies };
}

test("a cell that turns bold right after dim text stays bold in the snapshot", async (t) => {
  const input = "\x1b[2mdim\x1b[0m\r\n\x1b[1mB\x1b[0m \x1b[2mdim again\x1b[0m\r\n\x1b[1;38;5;1mred bold\x1b[0m";
  const { screen } = await screenAfter(20, 4, input);
  t.after(() => screen.dispose());
  const snapshot = screen.snapshot();
  assert.deepEqual(await replay(20, 4, snapshot.data), await replay(20, 4, input));
});

test("the intensity repair only reorders bold-on before normal-intensity", () => {
  assert.equal(repairIntensity("a\x1b[1;22mb"), "a\x1b[22;1mb");
  assert.equal(repairIntensity("\x1b[7;1;4;22mb"), "\x1b[7;22;1;4mb");
  // Colour arguments that happen to be 1 or 22 are not attributes.
  assert.equal(repairIntensity("\x1b[38;5;1;22mx"), "\x1b[38;5;1;22mx");
  assert.equal(repairIntensity("\x1b[38;2;1;1;1;1;22mx"), "\x1b[38;2;1;1;1;22;1mx");
  assert.equal(repairIntensity("\x1b[48;5;22;1mx"), "\x1b[48;5;22;1mx");
  // Already fine, or nothing to do.
  assert.equal(repairIntensity("\x1b[22;2mx\x1b[0m\x1b[1mB\x1b[22m"), "\x1b[22;2mx\x1b[0m\x1b[1mB\x1b[22m");
});

test("after a full-screen program's terminal gets narrower, snapshot and lastLine stop at the right edge", async (t) => {
  const { screen } = await screenAfter(
    20, 4,
    "\x1b[?1049h\x1b[1;1H0123456789ABCDEFGHIJ\x1b[4;1Hstatus line wide!!!!",
    [12, 4],
    "\x1b[1;1HNEW",
  );
  t.after(() => screen.dispose());
  const snapshot = screen.snapshot();
  assert.deepEqual([snapshot.cols, snapshot.rows], [12, 4]);
  assert.ok(!snapshot.data.includes("CDEFGHIJ"), "nothing from beyond column 12");
  const shown = await replay(12, 4, snapshot.data);
  assert.deepEqual(shown.lines, ["NEW3456789AB", "", "", "status line"]);
  assert.equal(screen.lastLine(), "status line");
});

test("colour queries are answered with a dark theme; several in one sequence each get theirs", async (t) => {
  const { screen, replies } = await screenAfter(20, 4, "\x1b]11;?\x07\x1b]10;?;?\x1b\\\x1b]10;#123456\x07");
  t.after(() => screen.dispose());
  assert.deepEqual(replies, [
    "\x1b]11;rgb:0a0a/0a0a/1212\x1b\\",
    "\x1b]10;rgb:d8d8/d8d8/e8e8\x1b\\",
    "\x1b]11;rgb:0a0a/0a0a/1212\x1b\\",
  ]);
});

test("lastLine skips frame-only lines, strips frame edges and is cut at 200 characters", async (t) => {
  const { screen } = await screenAfter(400, 6, "╭──────╮\r\n│ " + "long ".repeat(60) + "│\r\n╰──────╯\r\n\r\n");
  t.after(() => screen.dispose());
  const line = screen.lastLine();
  assert.equal(Array.from(line).length, 200);
  assert.ok(line.startsWith("long long"));
});

test("the title is the last one set, by OSC 0 or 2, and is not part of what a snapshot or the fingerprint says", async (t) => {
  const { screen } = await screenAfter(20, 4, "\x1b]1;icon only\x07hello");
  t.after(() => screen.dispose());
  assert.equal(screen.title, null);
  const before = screen.fingerprint();
  screen.write(Buffer.from("\x1b]0;✳ One\x07\x1b]2;⠂ Two; three\x1b\\"));
  await new Promise<void>((done) => screen.whenParsed(done));
  assert.equal(screen.title, "⠂ Two; three");
  assert.equal(screen.fingerprint(), before);
});
