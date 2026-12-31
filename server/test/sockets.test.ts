// The WebSocket layer with an in-memory host: the guard at the door, events, viewers, resize, slow viewers.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { WS_CLOSE_UNKNOWN_SESSION } from "../../shared/api.ts";
import type { Session } from "../../shared/api.ts";
import { connectWs, createFakeHosts, openEvents, openTerm, startTestServer, until } from "./helpers.ts";
import type { FakeHosts, TestServer } from "./helpers.ts";

let hosts: FakeHosts;
let server: TestServer;
let project: string;
const fakeOf = (id: string) => hosts.sessions.get(join(server.dataDir, "sessions", id))!;
const create = async (body: Record<string, unknown> = {}): Promise<Session> => (await server.api("POST", "/sessions", { profileId: "claude", cwd: project, ...body })).body;

before(async () => {
  hosts = createFakeHosts();
  // Tiny limits so the slow-viewer path can be reached with a few megabytes.
  server = await startTestServer({ host: hosts.api, term: { highWaterBytes: 64 * 1024, lowWaterBytes: 1024, missedBytes: 1000 } });
  project = join(server.dataDir, "project");
  mkdirSync(project);
});
after(() => server.destroy());

/** How an upgrade attempt ends: "open", or the HTTP status it was refused with. */
function upgrade(path: string, headers: Record<string, string>): Promise<"open" | number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}${path}`, { headers });
    ws.on("open", () => {
      ws.close();
      resolve("open");
    });
    ws.on("unexpected-response", (_req, res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    ws.on("error", reject);
  });
}

test("upgrades are refused unless they come from one of TDZ's own pages", async () => {
  const own = `http://127.0.0.1:${server.port}`;
  for (const path of ["/ws/events", "/ws/term/whatever"]) {
    assert.equal(await upgrade(path, {}), 403, "no Origin");
    assert.equal(await upgrade(path, { origin: "https://evil.example" }), 403, "foreign Origin");
    assert.equal(await upgrade(path, { origin: `http://127.0.0.1:${server.port + 1}` }), 403, "another port");
    assert.equal(await upgrade(path, { origin: "null" }), 403, "sandboxed page");
    assert.equal(await upgrade(path, { host: "evil.example", origin: "http://evil.example" }), 403, "unknown Host (DNS rebinding)");
    assert.equal(await upgrade(path, { origin: own, "sec-fetch-site": "cross-site" }), 403, "cross-site");
    assert.equal(await upgrade(path, { origin: own }), "open");
  }
  assert.equal(await upgrade(`/ws/events`, { host: `localhost:${server.port}`, origin: `http://localhost:${server.port}` }), "open");
  assert.equal(await upgrade("/ws/nope", { origin: own }), 404);
  assert.equal(await upgrade("/api/health", { origin: own }), 404);
  // behind an https proxy, a plain-http page on the same name is refused
  const proxied = { host: "localhost", "x-forwarded-proto": "https" };
  assert.equal(await upgrade("/ws/events", { ...proxied, origin: "http://localhost" }), 403);
  assert.equal(await upgrade("/ws/events", { ...proxied, origin: "https://localhost" }), "open");
  // a refused upgrade must not have registered a viewer anywhere
  assert.ok((await server.api("GET", "/sessions")).body.every((s: Session) => s.viewers === 0));
});

test("an unknown session closes the terminal socket with 4404", async () => {
  const term = await openTerm(server, "nosuchid");
  assert.equal((await term.closed).code, WS_CLOSE_UNKNOWN_SESSION);
});

test("events: the list on connect, then every change; chatty output is coalesced", async () => {
  const events = await openEvents(server);
  await until(() => events.lists.length === 1, "the first list");
  const session = await create();
  await until(() => events.lists.at(-1)?.find((s) => s.id === session.id)?.status === "running", "the new session in the list");

  // 40 prints in about 400 ms: far fewer lists than prints, and the last word still arrives
  const seen = events.lists.length;
  for (let i = 0; i < 40; i++) {
    fakeOf(session.id).print(`line ${i}\n`);
    await delay(10);
  }
  await until(() => events.lists.at(-1)?.find((s) => s.id === session.id)?.lastLine === "line 39", "the last line", 3000);
  assert.ok(events.lists.length - seen <= 3, `${events.lists.length - seen} lists for 40 prints`);

  // things people act on are not delayed
  const t0 = Date.now();
  await server.api("PATCH", `/sessions/${session.id}`, { name: "renamed" });
  await until(() => events.lists.at(-1)?.find((s) => s.id === session.id)?.name === "renamed", "the rename");
  assert.ok(Date.now() - t0 < 500);

  const term = await openTerm(server, session.id);
  await until(() => events.lists.at(-1)?.find((s) => s.id === session.id)?.viewers === 1, "viewers 1");
  await term.close();
  await until(() => events.lists.at(-1)?.find((s) => s.id === session.id)?.viewers === 0, "viewers 0");

  fakeOf(session.id).exit(0);
  await until(() => events.lists.at(-1)?.find((s) => s.id === session.id)?.status === "exited", "the exit");
  await server.api("DELETE", `/sessions/${session.id}`);
  await until(() => !events.lists.at(-1)?.some((s) => s.id === session.id), "the deletion");
  await events.close();
});

test("a viewer gets the screen, then the stream; input reaches the session; exit is announced", async () => {
  const session = await create({ cols: 90, rows: 28 });
  const fake = fakeOf(session.id);
  fake.print("before ");
  const term = await openTerm(server, session.id);
  const snapshot = await term.waitFor("snapshot");
  assert.deepEqual({ cols: snapshot.cols, rows: snapshot.rows, data: snapshot.data }, { cols: 90, rows: 28, data: "before " });
  assert.equal(snapshot.session.id, session.id);
  assert.equal(snapshot.session.viewers, 1);

  fake.print("after");
  await term.waitForOutput("after");
  assert.equal(term.output(), "after"); // nothing twice, nothing missing

  term.type("ls\r");
  await until(() => fake.input === "ls\r", "input at the host");

  term.ws.send("not json");
  term.ws.send(JSON.stringify({ t: "dance" }));
  term.ws.send(JSON.stringify({ t: "resize", cols: "x" }));
  term.ws.send(JSON.stringify({ t: "ping" }));
  await until(() => term.messages.filter((m) => m.t === "error").length === 3, "three error messages");

  fake.exit(7);
  assert.deepEqual(await term.waitFor("exit"), { t: "exit", exitCode: 7, signal: null });
  assert.equal(term.messages.filter((m) => m.t === "snapshot").length, 1); // the screen stays as it is
  assert.equal(term.ws.readyState, term.ws.OPEN); // and the socket too
  term.type("ignored");

  // attaching afterwards: the final screen, then the exit
  const late = await openTerm(server, session.id);
  const final = await late.waitFor("snapshot");
  assert.equal(final.data, "before after");
  assert.equal(final.session.status, "exited");
  assert.deepEqual(await late.waitFor("exit"), { t: "exit", exitCode: 7, signal: null });
  late.type("ignored");
  late.resize(80, 24);
  await delay(50);
  assert.equal(fake.input, "ls\r");

  // deleting the session closes whoever still looks at it
  await server.api("DELETE", `/sessions/${session.id}`);
  assert.equal((await late.closed).code, WS_CLOSE_UNKNOWN_SESSION);
  assert.equal((await term.closed).code, WS_CLOSE_UNKNOWN_SESSION);
});

test("resize: the latest request wins for everyone, and each viewer is told whose size it is", async () => {
  const session = await create();
  const a = await openTerm(server, session.id);
  const b = await openTerm(server, session.id);
  await a.waitFor("snapshot");
  await b.waitFor("snapshot");

  a.resize(80.4, 24);
  assert.deepEqual(await a.waitFor("resize"), { t: "resize", cols: 80, rows: 24, yours: true });
  assert.deepEqual(await b.waitFor("resize"), { t: "resize", cols: 80, rows: 24, yours: false });
  await until(async () => (await server.api("GET", `/sessions/${session.id}`)).body.cols === 80, "the new size on the record");

  // the same size asked for by the other viewer: no terminal change, but ownership moves
  const [seenA, seenB] = [a.messages.length, b.messages.length];
  b.resize(80, 24);
  assert.deepEqual(await b.waitFor("resize", seenB), { t: "resize", cols: 80, rows: 24, yours: true });
  assert.deepEqual(await a.waitFor("resize", seenA), { t: "resize", cols: 80, rows: 24, yours: false });

  // out-of-range requests are clamped
  const seen = b.messages.length;
  b.resize(1, 100000);
  assert.deepEqual(await b.waitFor("resize", seen), { t: "resize", cols: 20, rows: 200, yours: true });

  // a newcomer learns the size from its snapshot
  const c = await openTerm(server, session.id);
  const snapshot = await c.waitFor("snapshot");
  assert.deepEqual([snapshot.cols, snapshot.rows, snapshot.session.viewers], [20, 200, 3]);
  await Promise.all([a.close(), b.close(), c.close()]);
  await until(async () => (await server.api("GET", `/sessions/${session.id}`)).body.viewers === 0, "no viewers");
});

test("a resize sent before the snapshot is not lost", async () => {
  const session = await create();
  const ws = connectWs(`ws://127.0.0.1:${server.port}/ws/term/${session.id}`, server.origin);
  const messages: { t: string; cols?: number; yours?: boolean }[] = [];
  ws.on("message", (data, isBinary) => {
    if (!isBinary) messages.push(JSON.parse(data.toString()));
  });
  ws.on("open", () => ws.send(JSON.stringify({ t: "resize", cols: 120, rows: 40 })));
  await until(() => fakeOf(session.id).state.cols === 120, "the resize at the host");
  await until(() => messages.some((m) => m.t === "snapshot"), "the snapshot");
  // either the snapshot already has the new size, or a resize message follows it
  const snapshot = messages.find((m) => m.t === "snapshot")!;
  if (snapshot.cols !== 120) await until(() => messages.some((m) => m.t === "resize" && m.cols === 120 && m.yours), "the resize message");
  ws.close();
});

test("keys typed before the host connection is up are not lost", async () => {
  const session = await create();
  hosts.connectDelayMs = 300;
  try {
    const ws = connectWs(`ws://127.0.0.1:${server.port}/ws/term/${session.id}`, server.origin);
    ws.on("open", () => ws.send(Buffer.from("typed at once\r")));
    await until(() => fakeOf(session.id).input.includes("typed at once\r"), "the early keys at the host");
    ws.close();
  } finally {
    hosts.connectDelayMs = 0;
  }
});

test("a mark is answered once the input before it has reached the session, also when the host connection is slow", async () => {
  const session = await create();
  hosts.connectDelayMs = 300;
  try {
    const ws = connectWs(`ws://127.0.0.1:${server.port}/ws/term/${session.id}`, server.origin);
    const marked: number[] = [];
    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      const m = JSON.parse(data.toString());
      if (m.t === "marked") {
        assert.ok(fakeOf(session.id).input.includes(`message ${m.id}`), "input arrived before its mark");
        marked.push(m.id);
      }
    });
    ws.on("open", () => {
      ws.send(Buffer.from("message 1"));
      ws.send(JSON.stringify({ t: "mark", id: 1 }));
    });
    await until(() => marked.includes(1), "mark 1");
    ws.send(Buffer.from("message 2"));
    ws.send(JSON.stringify({ t: "mark", id: 2 }));
    await until(() => marked.includes(2), "mark 2");
    assert.deepEqual(marked, [1, 2]);
    ws.close();
  } finally {
    hosts.connectDelayMs = 0;
  }
});

test("a viewer whose host disappears is told the session ended, keeping its screen", async () => {
  const session = await create();
  const term = await openTerm(server, session.id);
  await term.waitFor("snapshot");
  fakeOf(session.id).vanish();
  assert.deepEqual(await term.waitFor("exit"), { t: "exit", exitCode: null, signal: null });
  assert.equal(term.messages.filter((m) => m.t === "snapshot").length, 1);
  assert.equal((await server.api("GET", `/sessions/${session.id}`)).body.status, "lost");
  await term.close();
});

test("a viewer that cannot keep up is resynced with a fresh snapshot; others are unaffected", async () => {
  const session = await create();
  const fake = fakeOf(session.id);
  const slow = await openTerm(server, session.id);
  const fast = await openTerm(server, session.id);
  await slow.waitFor("snapshot");
  await fast.waitFor("snapshot");

  // The slow browser stops reading; the session prints 24 MB.
  const socket = (slow.ws as unknown as { _socket: { pause(): void; resume(): void } })._socket;
  socket.pause();
  const chunk = "x".repeat(1024 * 1024);
  let total = 0;
  for (let i = 0; i < 24; i++) {
    fake.print(chunk);
    total += chunk.length;
    await delay(5);
  }
  await until(() => fast.output().length === total, "the fast viewer to have everything", 20_000);

  // It wakes up: instead of 24 MB of backlog it gets the current screen, then the live stream.
  fake.screen = "the current screen";
  socket.resume();
  const resync = await until(() => slow.messages.filter((m) => m.t === "snapshot")[1], "a second snapshot", 20_000);
  assert.equal(resync.t === "snapshot" && resync.data, "the current screen");
  assert.ok(slow.output().length === 0, "the backlog was dropped, not delivered late");
  fake.print("live again");
  await slow.waitForOutput("live again");
  assert.equal(slow.output(), "live again");
  assert.equal(fast.messages.filter((m) => m.t === "snapshot").length, 1);
  assert.equal((await server.api("GET", `/sessions/${session.id}`)).body.status, "running");
  await Promise.all([slow.close(), fast.close()]);
});

test("a terminal in the background is no viewer; back in front it gets what it missed, once", async () => {
  const session = await create();
  const fake = fakeOf(session.id);
  const viewers = async () => (await server.api("GET", `/sessions/${session.id}`)).body.viewers;
  const kept = await openTerm(server, session.id);
  assert.equal((await kept.waitFor("snapshot")).background, true);
  kept.resize(100, 30);
  await kept.waitFor("resize");

  kept.tell("background");
  await until(async () => (await viewers()) === 0, "nobody to be counted");
  fake.print("missed ");
  fake.print("this");
  kept.type("a delivery's last step");
  await until(() => fake.input === "a delivery's last step", "input from the background");
  assert.equal(kept.output(), "", "nothing is sent meanwhile");

  // a second device is alone with the session, and what the first asks for in the background is ignored
  const other = await openTerm(server, session.id);
  assert.equal((await other.waitFor("snapshot")).session.viewers, 1);
  kept.resize(50, 20);

  kept.tell("front");
  assert.deepEqual(await kept.waitFor("front"), { t: "front", viewers: 2 });
  assert.equal(kept.output(), "missed this");
  fake.print(", and on");
  await kept.waitForOutput("missed this, and on");
  assert.deepEqual([fake.state.cols, fake.state.rows], [100, 30]);
  assert.equal(kept.messages.filter((m) => m.t === "snapshot").length, 1);

  // the size was "its own" before; that ended with the background
  const seen = kept.messages.length;
  kept.tell("background");
  await until(async () => (await viewers()) === 1, "only the other to be counted");
  other.resize(100, 30);
  assert.equal((await other.waitFor("resize")).yours, true);
  kept.tell("front");
  await kept.waitFor("front", seen);
  assert.ok(!kept.messages.slice(seen).some((m) => m.t === "resize"));
  await Promise.all([kept.close(), other.close()]);
});

test("back in front after a new size or too much output, a terminal gets a snapshot instead", async () => {
  const session = await create();
  const fake = fakeOf(session.id);
  const kept = await openTerm(server, session.id);
  const other = await openTerm(server, session.id);
  await kept.waitFor("snapshot");
  await other.waitFor("snapshot");

  kept.tell("background");
  await until(async () => (await server.api("GET", `/sessions/${session.id}`)).body.viewers === 1, "the background");
  other.resize(70, 20);
  await other.waitFor("resize");
  let seen = kept.messages.length;
  kept.tell("front");
  const resized = await kept.waitFor("snapshot", seen);
  assert.deepEqual([resized.cols, resized.rows, resized.session.viewers], [70, 20, 2]);

  kept.tell("background");
  await until(async () => (await server.api("GET", `/sessions/${session.id}`)).body.viewers === 1, "the background again");
  fake.print("x".repeat(600));
  fake.print("y".repeat(600));
  fake.print("the end");
  await other.waitForOutput("the end");
  seen = kept.messages.length;
  assert.equal(kept.output(), "");
  kept.tell("front");
  assert.match((await kept.waitFor("snapshot", seen)).data, /the end$/);
  assert.equal(kept.output(), "");
  fake.print(" and on");
  await kept.waitForOutput(" and on");
  assert.equal(kept.output(), " and on");
  assert.ok(!kept.messages.some((m) => m.t === "front"), "one answer, not two");
  await Promise.all([kept.close(), other.close()]);
});

test("a session that ends while its terminal is in the background: the rest of its output, then the exit", async () => {
  const session = await create();
  const fake = fakeOf(session.id);
  const kept = await openTerm(server, session.id);
  await kept.waitFor("snapshot");
  kept.tell("background");
  await until(async () => (await server.api("GET", `/sessions/${session.id}`)).body.viewers === 0, "the background");
  fake.print("last words");
  fake.exit(3);
  assert.deepEqual(await kept.waitFor("exit"), { t: "exit", exitCode: 3, signal: null });
  assert.equal(kept.output(), "last words");
  kept.tell("front"); // it crossed the exit on the way: nothing more to say
  await server.api("DELETE", `/sessions/${session.id}`);
  assert.equal((await kept.closed).code, WS_CLOSE_UNKNOWN_SESSION);
  assert.ok(!kept.messages.some((m) => m.t === "front" || m.t === "error"));
});

test("closing the server closes the sockets but not the sessions", async () => {
  const other = await startTestServer({ host: hosts.api });
  try {
    mkdirSync(join(other.dataDir, "p"));
    const session = (await other.api("POST", "/sessions", { profileId: "shell", cwd: join(other.dataDir, "p") })).body;
    const term = await openTerm(other, session.id);
    await term.waitFor("snapshot");
    await other.close();
    assert.equal((await term.closed).code, 1001);
    assert.equal(hosts.sessions.get(join(other.dataDir, "sessions", session.id))!.state.status, "running");

    // a new server on the same data finds it running; one that died meanwhile, or lost its directory, is lost
    const again = await startTestServer({ host: hosts.api, dataDir: other.dataDir });
    assert.equal((await again.api("GET", `/sessions/${session.id}`)).body.status, "running");
    const back = await openTerm(again, session.id);
    await back.waitFor("snapshot");
    await again.close();
    await back.closed;

    hosts.sessions.get(join(other.dataDir, "sessions", session.id))!.vanish();
    mkdirSync(join(other.dataDir, "sessions", "orphan-directory"));
    const third = await startTestServer({ host: hosts.api, dataDir: other.dataDir });
    assert.equal((await third.api("GET", `/sessions/${session.id}`)).body.status, "lost");
    assert.equal((await third.api("GET", "/sessions")).body.length, 1);
    await third.close();
  } finally {
    await other.destroy();
  }
});
