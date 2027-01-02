// The REST API and the session manager's bookkeeping, with an in-memory host (no processes).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Session } from "../../shared/api.ts";
import { createFakeHosts, openEvents, startTestServer, tempDir, until } from "./helpers.ts";
import type { FakeHosts, TestServer } from "./helpers.ts";

let hosts: FakeHosts;
let server: TestServer;
let project: string;
const fakeOf = (id: string) => hosts.sessions.get(join(server.dataDir, "sessions", id))!;

before(async () => {
  hosts = createFakeHosts();
  server = await startTestServer({ host: hosts.api });
  project = join(server.dataDir, "my project");
  mkdirSync(project);
});
after(() => server.destroy());

test("health still answers", async () => {
  const res = await server.api("GET", "/health");
  assert.equal(res.status, 200);
  assert.equal(res.body.name, "tdz");
});

test("the API is behind the guard", async () => {
  const res = await fetch(`${server.origin}/api/sessions`);
  assert.equal(res.status, 403);
  const cross = await fetch(`${server.origin}/api/sessions`, { method: "POST", headers: { "x-tdz": "1", origin: "https://evil.example" } });
  assert.equal(cross.status, 403);
});

test("create from a profile: defaults, fake substitution, host meta, location", async () => {
  const res = await server.api("POST", "/sessions", { profileId: "claude-resume", cwd: project });
  assert.equal(res.status, 201);
  const s = res.body;
  assert.match(s.id, /^[a-z2-7]{10}$/);
  assert.deepEqual(
    { name: s.name, agent: s.agent, profileId: s.profileId, cwd: s.cwd, status: s.status, cols: s.cols, rows: s.rows, fake: s.fake, viewers: s.viewers, exitCode: s.exitCode },
    { name: "claude · resume · my project", agent: "claude", profileId: "claude-resume", cwd: project, status: "running", cols: 100, rows: 30, fake: true, viewers: 0, exitCode: null },
  );
  assert.match(s.command, /fake-agent\/bin\/claude -r$/);

  const { meta } = fakeOf(s.id);
  assert.equal(meta.file, "/bin/sh");
  assert.deepEqual(meta.args.slice(0, 3), ["-l", "-i", "-c"]);
  // the stand-in is exec'ed; TDZ's hook arguments (when there are any) sit right behind the program, the person's own after them
  assert.match(meta.args[3]!, /\nexec "\$_tdz"( --settings \S+)? -r\n/);
  assert.match(meta.args[3]!, /\n\S+fake-agent\/bin\/claude( --settings \S+)? -r\n/);
  assert.equal(meta.cwd, project);
  assert.equal(meta.env.TDZ_SESSION_ID, s.id);
  assert.equal(meta.env.TERM, "xterm-256color");
  assert.equal(meta.env.NODE_OPTIONS, undefined);
  assert.equal(meta.env.FAKE_AGENT_NODE, process.execPath);

  const locations = (await server.api("GET", "/locations")).body;
  assert.equal(locations[0].path, project);
  assert.equal(locations[0].exists, true);
  assert.deepEqual((await server.api("GET", `/sessions/${s.id}`)).body, s);
  assert.equal((await server.api("GET", "/sessions")).body[0].id, s.id);
});

test("create with an ad-hoc command, a name and a size; sizes are clamped", async () => {
  const res = await server.api("POST", "/sessions", { command: "htop -d 5", cwd: project, name: " top ", cols: 9999, rows: 1 });
  assert.equal(res.status, 201);
  assert.deepEqual(
    { name: res.body.name, agent: res.body.agent, command: res.body.command, profileId: res.body.profileId, cols: res.body.cols, rows: res.body.rows, fake: res.body.fake },
    { name: "top", agent: "custom", command: "htop -d 5", profileId: null, cols: 500, rows: 5, fake: false },
  );
  const shell = (await server.api("POST", "/sessions", { command: "", cwd: project, agent: "shell" })).body;
  assert.equal(shell.name, "shell · my project");
  assert.deepEqual(fakeOf(shell.id).meta.args, ["-l"]);
});

test("create: bad input is 400 with a reason", async () => {
  const bad = [
    {},
    { profileId: "claude" },
    { profileId: "claude", cwd: join(project, "missing") },
    { profileId: "claude", cwd: "relative" },
    { profileId: "nope", cwd: project },
    { cwd: project },
    { command: 5, cwd: project },
    { command: "x", agent: "robot", cwd: project },
    { profileId: "claude", cwd: project, cols: "wide" },
    { profileId: "claude", cwd: project, name: "x".repeat(500) },
    [],
  ];
  for (const body of bad) {
    const res = await server.api("POST", "/sessions", body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, "bad input");
    assert.equal(typeof res.body.reason, "string");
  }
  const malformed = await server.api("POST", "/sessions", "{not json");
  assert.equal(malformed.status, 400);
  assert.equal(JSON.stringify(malformed.body).includes("at "), false); // no stack trace
});

test("names lose invisible characters; a name with nothing visible falls back to the default", async () => {
  const tricky = await server.api("POST", "/sessions", { profileId: "shell", cwd: project, name: "  \u202Egnp.exe\u202C\u200B\u0007 ok\u0085 " });
  assert.equal(tricky.body.name, "gnp.exe ok");
  const blank = await server.api("POST", "/sessions", { profileId: "shell", cwd: project, name: "\u200B\u202E \u0000" });
  assert.equal(blank.status, 201);
  assert.match(blank.body.name, /^shell · my project( \d+)?$/); // (a number: other tests' sessions there may still run)
  assert.equal((await server.api("PATCH", `/sessions/${blank.body.id}`, { name: "re\u2066named\u2069\n" })).body.name, "renamed");
  assert.equal((await server.api("PATCH", `/sessions/${blank.body.id}`, { name: "\u200B" })).body.name, blank.body.name, "nothing visible: no name of the person's any more");

  const profile = await server.api("POST", "/profiles", { name: "\u202Eevil\u0001 twin", agent: "custom", command: "x" });
  assert.equal(profile.body.name, "evil twin");
  assert.equal((await server.api("POST", "/profiles", { name: "\u200B\u200D", agent: "custom", command: "x" })).status, 400);
  assert.equal((await server.api("PATCH", `/profiles/${profile.body.id}`, { name: "\uFEFF" })).status, 400);
  await server.api("DELETE", `/profiles/${profile.body.id}`);
});

test("the data directory and the database are private", () => {
  const mode = (path: string) => statSync(path).mode & 0o777;
  assert.equal(mode(server.dataDir), 0o700);
  assert.equal(mode(join(server.dataDir, "sessions")), 0o700);
  for (const file of ["tdz.db", "tdz.db-wal", "tdz.db-shm"]) {
    if (existsSync(join(server.dataDir, file))) assert.equal(mode(join(server.dataDir, file)), 0o600, file);
  }
  assert.ok(existsSync(join(server.dataDir, "tdz.db")));
});

test("an existing, too open data directory is closed at start-up", async () => {
  const dataDir = tempDir();
  chmodSync(dataDir, 0o755);
  writeFileSync(join(dataDir, "tdz.db"), "", { mode: 0o644 });
  chmodSync(join(dataDir, "tdz.db"), 0o644);
  const other = await startTestServer({ host: createFakeHosts().api, dataDir });
  try {
    assert.equal(statSync(dataDir).mode & 0o777, 0o700);
    assert.equal(statSync(join(dataDir, "tdz.db")).mode & 0o777, 0o600);
  } finally {
    await other.destroy();
  }
});

test("no more than maxSessions run at once", async () => {
  const others = createFakeHosts();
  const other = await startTestServer({ host: others.api, config: { TDZ_MAX_SESSIONS: "2" } });
  try {
    const create = () => other.api("POST", "/sessions", { profileId: "shell", cwd: other.dataDir });
    const first = await create();
    assert.equal((await create()).status, 201);
    const third = await create();
    assert.equal(third.status, 409);
    assert.match(third.body.reason, /limit/);
    assert.equal((await other.api("GET", "/sessions")).body.length, 2);
    // ended sessions do not count; restarting one does
    others.sessions.get(join(other.dataDir, "sessions", first.body.id))!.exit(0);
    await until(async () => (await other.api("GET", `/sessions/${first.body.id}`)).body.status === "exited", "exit");
    assert.equal((await create()).status, 201);
    assert.equal((await other.api("POST", `/sessions/${first.body.id}/restart`)).status, 409);
  } finally {
    await other.destroy();
  }
});

test("a host that cannot start: 500 with the reason, and nothing left behind", async () => {
  const before = (await server.api("GET", "/sessions")).body.length;
  hosts.launchError = new Error("node-pty is not built");
  try {
    const res = await server.api("POST", "/sessions", { profileId: "shell", cwd: project });
    assert.equal(res.status, 500);
    assert.match(res.body.reason, /node-pty is not built/);
  } finally {
    hosts.launchError = null;
  }
  assert.equal((await server.api("GET", "/sessions")).body.length, before);
});

test("rename, stop, kill, restart, delete — and their wrong-state answers", async () => {
  const s = (await server.api("POST", "/sessions", { profileId: "codex", cwd: project })).body;
  const dir = join(server.dataDir, "sessions", s.id);
  assert.ok(existsSync(dir));

  assert.equal((await server.api("PATCH", `/sessions/${s.id}`, { name: "night shift" })).body.name, "night shift");
  const unnamed = (await server.api("PATCH", `/sessions/${s.id}`, { name: "" })).body;
  assert.deepEqual([unnamed.name, unnamed.named], [s.name, false], "taken away again: the made-up name is back");
  await server.api("PATCH", `/sessions/${s.id}`, { name: "night shift" });
  assert.equal((await server.api("PATCH", `/sessions/${s.id}`, {})).status, 400);

  // running: no restart, no delete
  assert.equal((await server.api("POST", `/sessions/${s.id}/restart`)).status, 409);
  assert.equal((await server.api("DELETE", `/sessions/${s.id}`)).status, 409);
  assert.ok(existsSync(dir));

  assert.equal((await server.api("POST", `/sessions/${s.id}/stop`)).status, 200);
  const stopped = await until(async () => {
    const now = (await server.api("GET", `/sessions/${s.id}`)).body;
    return now.status === "exited" ? now : null;
  }, "the session to exit");
  assert.equal(stopped.signal, "SIGHUP");
  assert.equal(stopped.exitCode, null);
  assert.ok(stopped.exitedAt);

  // ended: no stop, no kill
  assert.equal((await server.api("POST", `/sessions/${s.id}/stop`)).status, 409);
  assert.equal((await server.api("POST", `/sessions/${s.id}/kill`)).status, 409);

  // restart = a new session like the old one; the command is resolved again with the current setting
  assert.equal((await server.api("PATCH", "/settings", { fakeAgents: false })).body.fakeAgents, false);
  const again = await server.api("POST", `/sessions/${s.id}/restart`);
  assert.equal(again.status, 201);
  assert.notEqual(again.body.id, s.id);
  assert.deepEqual(
    { name: again.body.name, command: again.body.command, fake: again.body.fake, cwd: again.body.cwd, profileId: again.body.profileId, status: again.body.status },
    { name: "night shift", command: "codex", fake: false, cwd: project, profileId: "codex", status: "running" },
  );
  assert.equal((await server.api("PATCH", "/settings", { fakeAgents: true })).body.fakeAgents, true);

  assert.equal((await server.api("POST", `/sessions/${again.body.id}/kill`)).status, 200);
  const killed = await until(async () => {
    const now = (await server.api("GET", `/sessions/${again.body.id}`)).body;
    return now.status === "exited" ? now : null;
  }, "the session to be killed");
  assert.equal(killed.signal, "SIGKILL");

  // delete removes the record and the directory
  assert.equal((await server.api("DELETE", `/sessions/${s.id}`)).status, 204);
  assert.equal(existsSync(dir), false);
  assert.ok(existsSync(join(server.dataDir, "sessions", again.body.id)));
  assert.equal((await server.api("GET", `/sessions/${s.id}`)).status, 404);

  for (const [method, path] of [["GET", ""], ["PATCH", ""], ["DELETE", ""], ["POST", "/stop"], ["POST", "/kill"], ["POST", "/restart"]] as const) {
    const res = await server.api(method, `/sessions/nosuchid${path}`, method === "PATCH" ? { name: "x" } : undefined);
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(res.body.error, "not found");
  }
});

test("the order is the person's: a move is stored and told, a new session comes on top, a restarted one where it was", async () => {
  const others = createFakeHosts();
  const dataDir = tempDir();
  const open = () => startTestServer({ host: others.api, dataDir });
  let other = await open();
  let events = await openEvents(other);
  const inOrder = (list: Session[]) => [...list].sort((a, b) => b.place - a.place).map((s) => s.name).join(" ");
  const order = async () => inOrder((await other.api("GET", "/sessions")).body);
  const create = async (name: string): Promise<string> => (await other.api("POST", "/sessions", { profileId: "shell", cwd: dataDir, name })).body.id;
  const move = (id: string, before: unknown) => other.api("POST", `/sessions/${id}/move`, { before });
  const end = async (id: string) => {
    others.sessions.get(join(dataDir, "sessions", id))!.exit(0);
    await until(async () => (await other.api("GET", `/sessions/${id}`)).body.status === "exited", "exit");
  };
  try {
    const [a, b, c, d] = [await create("a"), await create("b"), await create("c"), await create("d")];
    assert.equal(await order(), "d c b a");

    const moved = await move(a, c);
    assert.deepEqual([moved.status, moved.body.id], [200, a]);
    assert.equal(await order(), "d a c b");
    await until(() => inOrder(events.lists.at(-1) ?? []) === "d a c b", "the other pages to be told");
    await move(d, null);
    assert.equal(await order(), "a c b d");
    await move(d, null); // there already
    assert.equal(await order(), "a c b d");
    await Promise.all([move(d, a), move(b, a)]); // two at once: both count, whichever arrives first
    assert.ok(["d b a c", "b d a c"].includes(await order()));
    await move(d, b);
    assert.equal(await order(), "d b a c");

    // what cannot be
    assert.equal((await move("nobody2345", a)).status, 404);
    assert.equal((await move(a, "nobody2345")).status, 404);
    for (const before of [undefined, 3, [b], a]) assert.equal((await move(a, before)).status, 400, String(before));
    assert.equal((await other.api("POST", `/sessions/${a}/move`, [b])).status, 400);

    // an ended one is not moved, but still marks the place it has; restarted, it is back there
    await end(b);
    assert.equal((await move(b, null)).status, 409);
    assert.equal((await move(c, b)).status, 200);
    assert.equal(await order(), "d c b a");
    const again = (await other.api("POST", `/sessions/${b}/restart`)).body;
    await other.api("DELETE", `/sessions/${b}`);
    assert.equal(await order(), "d c b a");
    assert.notEqual(again.id, b);

    // another server on the same data
    await events.close();
    await other.close();
    other = await open();
    events = await openEvents(other);
    assert.equal(await order(), "d c b a");
    await create("e");
    assert.equal(await order(), "e d c b a");
  } finally {
    await events.close();
    await other.destroy();
  }
});

test("restart refuses when the folder is gone", async () => {
  const gone = join(server.dataDir, "short-lived");
  mkdirSync(gone);
  const s = (await server.api("POST", "/sessions", { command: "true", cwd: gone })).body;
  fakeOf(s.id).exit(0);
  await until(async () => (await server.api("GET", `/sessions/${s.id}`)).body.status === "exited", "exit");
  rmSync(gone, { recursive: true });
  const res = await server.api("POST", `/sessions/${s.id}/restart`);
  assert.equal(res.status, 409);
  assert.match(res.body.reason, /no longer exists/);
  assert.equal((await server.api("GET", "/locations")).body.find((l: { path: string }) => l.path === gone).exists, false);
});

test("a host that vanishes without an exit record leaves the session lost", async () => {
  const s = (await server.api("POST", "/sessions", { profileId: "opencode", cwd: project })).body;
  fakeOf(s.id).print("working…\n");
  fakeOf(s.id).vanish();
  const lost = await until(async () => {
    const now = (await server.api("GET", `/sessions/${s.id}`)).body;
    return now.status === "lost" ? now : null;
  }, "the session to be lost");
  assert.equal(lost.exitCode, null);
  assert.equal(lost.lastLine, "working…");
  assert.ok(lost.exitedAt);
});

test("profiles over the API; deleting one unlinks its sessions", async () => {
  const made = await server.api("POST", "/profiles", { name: "aider", agent: "custom", command: "aider" });
  assert.equal(made.status, 201);
  assert.equal((await server.api("GET", "/profiles")).body.at(-1).id, made.body.id);
  assert.equal((await server.api("PATCH", `/profiles/${made.body.id}`, { command: "aider --yes" })).body.command, "aider --yes");
  assert.equal((await server.api("PATCH", "/profiles/claude", { name: "Claude" })).body.name, "Claude");
  assert.equal((await server.api("PATCH", "/profiles/claude", { name: "claude" })).status, 200);
  assert.equal((await server.api("POST", "/profiles", { name: "x" })).status, 400);
  assert.equal((await server.api("PATCH", "/profiles/nope", { name: "x" })).status, 404);
  assert.equal((await server.api("DELETE", "/profiles/shell")).status, 409);

  const s = (await server.api("POST", "/sessions", { profileId: made.body.id, cwd: project })).body;
  assert.equal(s.profileId, made.body.id);
  assert.equal(s.command, "aider --yes");
  assert.equal((await server.api("DELETE", `/profiles/${made.body.id}`)).status, 204);
  assert.equal((await server.api("GET", `/sessions/${s.id}`)).body.profileId, null);
  assert.equal((await server.api("DELETE", `/profiles/${made.body.id}`)).status, 404);
});

test("locations can be forgotten; the folder stays", async () => {
  const list = (await server.api("GET", "/locations")).body;
  const entry = list.find((l: { path: string }) => l.path === project);
  assert.equal(entry.display.endsWith(basename(project)), true);
  assert.equal((await server.api("DELETE", `/locations/${entry.id}`)).status, 204);
  assert.equal((await server.api("DELETE", `/locations/${entry.id}`)).status, 404);
  assert.ok(existsSync(project));
});

test("fs/dirs completes folder names and nothing else", async () => {
  mkdirSync(join(project, "src"));
  writeFileSync(join(project, "secret.txt"), "do not list");
  const res = await server.api("GET", `/fs/dirs?path=${encodeURIComponent(project + "/s")}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.entries.map((e: { name: string }) => e.name), ["src"]);
  assert.equal(res.body.dir, project);
  assert.equal((await server.api("GET", "/fs/dirs")).body.dir, res.body.home);
  assert.equal((await server.api("GET", "/fs/dirs?path=a&path=b")).status, 400);
});

test("settings and unknown paths", async () => {
  assert.deepEqual((await server.api("GET", "/settings")).body, { theme: "night-city", fakeAgents: true, tmux: false, hooks: { claude: true, codex: true, opencode: true }, notify: { needsInput: true, turnDone: false, exited: false }, usage: { claude: "auto", codex: "auto" }, autoContinue: false, autoSwitch: false });
  assert.equal((await server.api("PATCH", "/settings", { fakeAgents: 1 })).status, 400);
  assert.equal((await server.api("GET", "/nope")).status, 404);
});
