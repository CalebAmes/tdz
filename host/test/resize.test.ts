// Snapshots after the terminal changed size: a re-attaching viewer must get the same picture as a
// viewer that was there all along — in particular nothing left over from a wider screen.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { HostConnection } from "../src/client.ts";
import { LiveViewer, Recorder, Sandbox, takeSnapshot, waitFor } from "../test-support/harness.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function resizeAndWait(connection: HostConnection, cols: number, rows: number): Promise<void> {
  connection.resize(cols, rows);
  await waitFor(`the size ${cols}x${rows}`, () => connection.state.cols === cols && connection.state.rows === rows);
}

async function assertSnapshotMatchesLiveViewer(viewer: LiveViewer, connection: HostConnection, what: string): Promise<void> {
  const { fromSnapshot, live, snapshot } = await viewer.compareWithSnapshot(connection);
  assert.deepEqual([snapshot.cols, snapshot.rows], [connection.state.cols, connection.state.rows], `${what}: snapshot size`);
  assert.deepEqual(fromSnapshot, live, `${what}: a viewer attaching now sees what a viewer that followed along sees`);
}

for (const flavour of ["claude", "codex", "opencode"] as const) {
  test(`${flavour}: snapshots stay true through narrower, shorter and wider terminals`, async (t) => {
    const sandbox = new Sandbox(t);
    const session = await sandbox.agent("s", flavour, { cols: 41, rows: 36 });
    const connection = await sandbox.connect(session);
    const output = new Recorder(connection);
    await waitFor("the agent to draw itself", () => output.length > 0);
    await sleep(300);
    const viewer = await LiveViewer.attach(connection);
    t.after(() => viewer.dispose());

    const prompt = async (text: string) => {
      const before = output.length;
      connection.input(`${text}\r`);
      await waitFor("an answer", () => output.length > before + 1500);
      await sleep(300);
    };

    // Narrower and shorter, then work in the smaller terminal (this is the case that went wrong:
    // the full-screen agent's old, wider lines leaked into the snapshot).
    await resizeAndWait(connection, 35, 32);
    await prompt("unicode please");
    await assertSnapshotMatchesLiveViewer(viewer, connection, "after shrinking");
    const shrunk = await viewer.compareWithSnapshot(connection);
    for (const line of shrunk.fromSnapshot.lines) {
      assert.ok(line.length <= 35 * 2, "no line of the snapshot is longer than the terminal is wide");
    }
    assert.equal(shrunk.fromSnapshot.alternateScreen, flavour === "opencode");

    // Much shorter only.
    await resizeAndWait(connection, 35, 12);
    await sleep(300);
    await assertSnapshotMatchesLiveViewer(viewer, connection, "after losing rows");

    // Wider and taller again, more output.
    await resizeAndWait(connection, 60, 30);
    await prompt("hello again");
    await assertSnapshotMatchesLiveViewer(viewer, connection, "after growing");
  });
}

test("a plain shell: re-wrapped lines and scrollback survive shrinking and growing", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.launch("s", { file: "/bin/sh", env: { PS1: "tdz$ " }, cols: 60, rows: 20 });
  const connection = await sandbox.connect(session);
  const output = new Recorder(connection);
  await waitFor("the prompt", async () => (await takeSnapshot(connection)).data.includes("tdz$ "));
  const viewer = await LiveViewer.attach(connection);
  t.after(() => viewer.dispose());

  const run = async (command: string, marker: string) => {
    connection.input(`${command}; echo ${marker}\r`);
    await waitFor(`"${marker}" from the shell`, () => output.text().includes(`\n${marker}`));
  };
  // Lines longer than the terminal is about to be, and enough of them to fill the scrollback.
  await run("for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25; do echo \"$i 0123456789abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ\"; done", "filled");
  await assertSnapshotMatchesLiveViewer(viewer, connection, "before any resize");

  await resizeAndWait(connection, 30, 10);
  await assertSnapshotMatchesLiveViewer(viewer, connection, "after shrinking");
  await run("echo narrow", "narrowed");
  await assertSnapshotMatchesLiveViewer(viewer, connection, "after output in the narrow terminal");

  await resizeAndWait(connection, 80, 24);
  await run("echo wide", "widened");
  await assertSnapshotMatchesLiveViewer(viewer, connection, "after growing");
});

test("lastLine after shrinking a full-screen program holds nothing from beyond the right edge", async (t) => {
  const sandbox = new Sandbox(t);
  // Alternate screen, one long line at the bottom; after the resize only its left part is rewritten.
  const session = await sandbox.sh(
    "s",
    "stty -echo; printf '\\033[?1049h\\033[5;1Hstatus: everything is fine over here ENDMARK'; read go; printf '\\033[5;1Hstatus: ok'; sleep 60",
    { cols: 60, rows: 5 },
  );
  const connection = await sandbox.connect(session);
  await waitFor("the long line as lastLine", () => connection.state.lastLine.endsWith("ENDMARK"));
  await resizeAndWait(connection, 20, 5);
  // Without any new output, the line is reported again as it now shows.
  await waitFor("the cut line as lastLine", () => connection.state.lastLine === "status: everything i");
  connection.input("\r");
  await waitFor("a lastLine without leftovers", () => connection.state.lastLine === "status: okerything i");
  const viewer = await LiveViewer.attach(connection);
  t.after(() => viewer.dispose());
  const { lines } = await viewer.screen();
  assert.equal(lines.at(-1), "status: okerything i");
});
