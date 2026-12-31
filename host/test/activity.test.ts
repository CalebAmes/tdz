// lastOutputAt is the dashboard's "is it busy?" signal, so it must mean "the screen changed", not
// "bytes arrived": agents waiting at a dialog may repaint the same frame for as long as they wait.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readState } from "../src/client.ts";
import { Recorder, Sandbox, waitFor } from "../test-support/harness.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const PROGRAMS = {
  // Clears the screen and draws the same dialog ten times a second.
  sameFrame: "while :; do printf '\\033[H\\033[2JAllow this edit?\\r\\n[ yes ]  [ no ]'; sleep 0.1; done",
  // The same, but only moving the cursor and changing colours: still nothing new to read.
  sameText: "printf 'waiting'; while :; do printf '\\r\\033[7mwaiting\\033[0m'; sleep 0.1; printf '\\r\\033[2mwaiting\\033[0m\\033[3D'; sleep 0.1; done",
  spinner: "while :; do for c in '|' '/' '-' '+'; do printf '\\r%s working' \"$c\"; sleep 0.1; done; done",
  numberedLines: 'i=0; while :; do i=$((i+1)); echo "line $i"; sleep 0.1; done',
  // Scrolling counts even when every line reads the same.
  identicalLines: "while :; do echo same; sleep 0.1; done",
};

test("lastOutputAt follows changes of the screen, not the arrival of bytes", async (t) => {
  const sandbox = new Sandbox(t);
  const names = Object.keys(PROGRAMS) as Array<keyof typeof PROGRAMS>;
  const sessions = await Promise.all(names.map((name) => sandbox.sh(name, PROGRAMS[name])));
  const watched = await Promise.all(sessions.map(async (session) => {
    const connection = await sandbox.connect(session);
    return { name: session.meta.id, session, connection, output: new Recorder(connection) };
  }));

  // The first output always counts; then give every screen time to be looked at and settle.
  await waitFor("first output everywhere", () => watched.every(({ connection }) => connection.state.lastOutputAt !== null));
  await sleep(2500);
  const before = new Map(watched.map(({ name, connection, output }) => [name, { at: connection.state.lastOutputAt, bytes: output.length }]));
  await sleep(3500);

  for (const { name, session, connection, output } of watched) {
    const earlier = before.get(name) as { at: string | null; bytes: number };
    assert.ok(output.length > earlier.bytes, `${name}: the program kept printing`);
    const advanced = connection.state.lastOutputAt !== earlier.at;
    if (name === "sameFrame" || name === "sameText") {
      assert.equal(advanced, false, `${name}: repainting the same text is not activity`);
      assert.equal(readState(session.dir)?.lastOutputAt, earlier.at);
    } else {
      assert.equal(advanced, true, `${name}: a changing screen is activity`);
      assert.ok(Date.parse(connection.state.lastOutputAt as string) > Date.parse(earlier.at as string));
    }
  }
});

test("fake agents are silent while they wait, and read as quiet", async (t) => {
  const sandbox = new Sandbox(t);
  const flavours = ["claude", "codex", "opencode"] as const;
  const watched = await Promise.all(flavours.map(async (flavour) => {
    const session = await sandbox.agent(flavour, flavour);
    const connection = await sandbox.connect(session);
    return { flavour, connection, output: new Recorder(connection) };
  }));
  const quietFor = async (ms: number, when: string) => {
    const before = watched.map(({ connection, output }) => [output.length, connection.state.lastOutputAt]);
    await sleep(ms);
    watched.forEach(({ flavour, connection, output }, index) => {
      assert.deepEqual([output.length, connection.state.lastOutputAt], before[index], `${flavour} ${when}: no bytes, no activity`);
    });
  };

  await waitFor("the agents to draw themselves", () => watched.every(({ output }) => output.length > 0));
  await sleep(1500);
  await quietFor(2500, "idle at its input box");

  for (const { connection } of watched) connection.input("hello danger\r");
  await waitFor("the permission dialogs", () =>
    watched.every(({ output }) => /proceed|Permission required|make the following edits/i.test(output.text())), 20_000);
  await sleep(1500);
  await quietFor(2500, "waiting at its permission dialog");
});

test("a title is reported once a second at most, and one in which only the agent's mark moves is reported once", async (t) => {
  const sandbox = new Sandbox(t);
  const [spinning, counting] = await Promise.all([
    sandbox.sh("spinning", "while :; do for c in ⠂ ⠐ ✳; do printf '\\033]0;%s Fix the login\\007' $c; sleep 0.05; done; done"),
    sandbox.sh("counting", "i=0; while :; do i=$((i+1)); printf '\\033]2;Step %s\\007' $i; sleep 0.02; done"),
  ]);
  const watched = await Promise.all([spinning, counting].map(async (session) => {
    const connection = await sandbox.connect(session);
    const seen = { connection, states: 0 };
    connection.onState(() => seen.states++);
    return seen;
  }));
  await waitFor("both titles", () => watched[0]!.connection.state.title === "✳ Fix the login" && /^Step \d+$/.test(watched[1]!.connection.state.title ?? ""));
  const [spun, counted] = watched.map((seen) => seen.states);
  await sleep(3000);
  assert.equal(watched[0]!.states, spun, "the mark alone is no news");
  assert.ok(watched[1]!.states > counted! && watched[1]!.states - counted! <= 4, `${watched[1]!.states - counted!} states in three seconds`);
});
