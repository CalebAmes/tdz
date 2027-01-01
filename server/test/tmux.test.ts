// tmux through the API, with a real tmux (whichever the login shell finds) on a private socket, the
// real session host, and programs typed into. Skipped when there is no tmux on this machine.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Session, TermServerMessage, TmuxSession, TmuxStatus } from "../../shared/api.ts";
import { locateTmux } from "../src/tmux/locate.ts";
import { growTree, signalTree } from "../src/tmux/process-tree.ts";
import { openTerm, startTestServer, tempDir, until } from "./helpers.ts";
import type { TermClient, TestServer } from "./helpers.ts";

const found = await locateTmux({ configured: null, env: process.env });
const skip = found.path === null && "tmux is not installed";

// dash where there is one (macOS, Debian): the /bin/sh of macOS is bash, which adds a "logout" of its own
// after "exit" and a prompt with words in it, and both would be read as the program's last line.
const SH = existsSync("/bin/dash") ? "/bin/dash" : "/bin/sh";

// A socket folder of its own: the person's tmux server, if one is running, is never seen or touched.
const socketDir = tempDir();
const baseEnv = (): Record<string, string | undefined> => ({ ...process.env, TMUX: undefined, TMUX_PANE: undefined, TMUX_TMPDIR: socketDir, SHELL: SH, FAKE_AGENT_SPEED: "0", FAKE_AGENT_HOME: join(socketDir, "fake-agent") });
const STEP_MS = 250;

function tmux(...args: string[]): { ok: boolean; out: string } {
  const result = spawnSync(found.path!, ["-u", ...args], { env: baseEnv(), encoding: "utf8", timeout: 5000 });
  return { ok: result.status === 0, out: result.stdout.trim() };
}
/** The names of the tmux sessions there are, as tmux lists them. */
const names = () => tmux("list-sessions", "-F", "#{session_name}").out.split("\n").filter(Boolean);
const hasSession = (name: string) => names().includes(name);
/** Waits until tmux has the session a launch made, ends it, and waits until nothing of it (or, if it was the last one, of the tmux server) is left. */
async function seenAndKilled(on: TestServer, { id, tmux: made }: Session): Promise<void> {
  if (made) await until(() => hasSession(made.name), "tmux to have it");
  assert.equal((await on.api("POST", `/sessions/${id}/kill`)).status, 200);
  if (made) await until(() => !hasSession(made.name) && (names().length > 0 || !tmux("list-sessions").ok), "tmux to have let go of it");
}
/** tmux's id for the session with exactly this name (what a command is safely aimed at). */
const idOf = (name: string) => tmux("list-sessions", "-F", "#{session_id}:#{session_name}").out.split("\n").find((line) => line.slice(line.indexOf(":") + 1) === name)?.split(":")[0] ?? "";
const panePids = (name: string) => tmux("list-panes", "-s", "-t", idOf(name), "-F", "#{pane_pid}").out.split("\n").filter(Boolean).map(Number);
function isGone(pid: number): boolean {
  const stat = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  return stat === "" || stat.includes("Z");
}

let server: TestServer;
const start = (over: { dataDir?: string; home?: string; config?: Record<string, string> } = {}) => startTestServer({ config: { TDZ_TMUX: found.path! }, env: baseEnv(), tmuxStopStepMs: STEP_MS, ...over });
const listed = async (): Promise<TmuxSession[]> => (await server.api("GET", "/tmux")).body.sessions;
const sessionNow = async (id: string): Promise<Session> => (await server.api("GET", `/sessions/${id}`)).body;
const ended = (id: string) => until(async () => ((await sessionNow(id)).status === "running" ? null : sessionNow(id)), `session ${id} to end`, 15_000);
/** The session is no longer in TDZ's list at all. */
const left = (id: string) => until(async () => (await server.api("GET", `/sessions/${id}`)).status === 404, `session ${id} to leave the list`, 15_000);
/** A terminal on the session and a way to read everything it has shown (every screen it was sent and what followed). */
async function terminal(id: string): Promise<TermClient & { screen(): string }> {
  const term = await openTerm(server, id);
  await term.waitFor("snapshot");
  return { ...term, screen: () => term.messages.map((message) => (message.t === "snapshot" ? message.data : "")).join("") + term.output() };
}
const shows = (term: { screen(): string }, text: string) => until(() => term.screen().includes(text), `"${text}" on the screen`, 15_000);
/** The last screen a terminal was sent as a whole, and the session it came with. */
const lastSnapshot = (term: TermClient) => term.messages.findLast((message) => message.t === "snapshot") as Extract<TermServerMessage, { t: "snapshot" }>;
/** The prefix key as typed (Ctrl-b unless this machine's tmux is configured otherwise). */
let prefixKey = "\x02";

before(async () => {
  if (skip) return;
  server = await start();
  await server.api("PATCH", "/settings", { tmux: false }); // the tests that want it turn it on
});
after(async () => {
  if (skip) return;
  // Whatever still runs in panes goes first: a tmux server that is killed need not take it along.
  const pids = tmux("list-panes", "-a", "-F", "#{pane_pid}").out.split("\n").filter(Boolean).map(Number);
  const tree = await growTree(new Map(), pids, process.env);
  tmux("kill-server");
  if (tree) signalTree(tree, "SIGKILL");
  await server.destroy();
  rmSync(server.home, { recursive: true, force: true }); // a server restarted on its old home does not remove it itself
  rmSync(socketDir, { recursive: true, force: true });
});

test("status: where tmux is, its version and prefix key; no tmux server running is an empty list, not an error", { skip }, async () => {
  const res = await server.api("GET", "/tmux");
  const status: TmuxStatus = res.body.status;
  assert.deepEqual([res.status, status.available, status.path, status.reason, res.body.sessions], [200, true, found.path, null, []]);
  assert.ok(status.version === null || status.version.length > 0);
  assert.ok(status.prefix === null || /^[\w^-]{1,20}$/.test(status.prefix), String(status.prefix));
  const ctrl = /^C-([a-z])$/.exec(status.prefix ?? "");
  if (ctrl) prefixKey = String.fromCharCode(ctrl[1]!.charCodeAt(0) - 96);
  assert.equal((await server.api("POST", "/tmux/attach", { name: "nothing" })).status, 404);
  assert.equal((await server.api("POST", "/tmux/kill", { name: "nothing" })).status, 404);
  for (const body of [{}, { name: "" }, { name: 5 }, []]) assert.equal((await server.api("POST", "/tmux/attach", body)).status, 400);
});

test("a new install starts agents and shells in tmux; turned off by hand it stays off, also after a restart", { skip }, async () => {
  const fresh = await start();
  let again: TestServer | null = null;
  try {
    assert.equal((await fresh.api("GET", "/settings")).body.tmux, true);
    for (const command of ["claude", ""]) {
      const { body } = await fresh.api("POST", "/sessions", { command, cwd: fresh.home });
      assert.deepEqual(body.tmux, { name: `tdz-${body.id}`, role: "launch" }, command);
      await seenAndKilled(fresh, body);
    }
    assert.equal((await fresh.api("PATCH", "/settings", { tmux: false })).body.tmux, false);
    await fresh.close();
    again = await start({ dataDir: fresh.dataDir });
    assert.equal((await again.api("GET", "/settings")).body.tmux, false);
    const plain = await again.api("POST", "/sessions", { command: "sleep 30", cwd: again.home });
    assert.deepEqual([plain.status, plain.body.tmux], [201, null]);
    await seenAndKilled(again, plain.body);
  } finally {
    await (again ?? fresh).destroy();
    rmSync(fresh.home, { recursive: true, force: true });
  }
});

test("a tmux that is gone, or that cannot be used from TDZ's data folder, is not shown as on: sessions start without it", { skip }, async () => {
  const link = join(socketDir, "tmux-link");
  symlinkSync(found.path!, link);
  const around = tempDir();
  const odd = join(around, "data #1");
  mkdirSync(odd);
  const starts = async (on: TestServer) => {
    const { status, body } = await on.api("POST", "/sessions", { command: "sleep 30", cwd: on.home });
    assert.equal(status, 201, JSON.stringify(body));
    await seenAndKilled(on, body);
    return body.tmux?.role ?? null;
  };
  const shown = async (on: TestServer) => (await on.api("GET", "/settings")).body.tmux;
  const linked = await start({ config: { TDZ_TMUX: link } });
  const oddly = await start({ dataDir: odd });
  try {
    await linked.api("PATCH", "/settings", { tmux: true });
    assert.deepEqual([await shown(linked), await starts(linked)], [true, "launch"]);
    rmSync(link);
    assert.deepEqual([await starts(linked), await shown(linked)], [null, false], "gone, though it was turned on by hand");
    assert.deepEqual([await shown(oddly), await starts(oddly)], [false, null]);
    const refused = await oddly.api("PATCH", "/settings", { tmux: true });
    assert.deepEqual([refused.status, /data folder cannot be used with tmux .*contains "#"/.test(refused.body.reason)], [400, true], refused.body.reason);
  } finally {
    for (const one of [linked, oddly]) await one.destroy();
    rmSync(around, { recursive: true, force: true });
  }
});

test("sessions with odd names are listed as tmux names them and attached to exactly — a name that starts another is not that other", { skip }, async (t) => {
  const asked = ["work", "wo", 'notes and "ideas"', "it's $HOME `id`", "dots.and:colons", "ünï ✓"];
  asked.forEach((name, index) => assert.ok(tmux("new-session", "-d", "-s", name, "-x", "100", "-y", "30", "-c", socketDir, `echo 'IN<${index}>'; exec ${SH}`).ok, name));
  // tmux has the last word on names (before 3.7 "." and ":" become "_"); whatever it says must come back through our reading of it
  const listedNames = names();
  assert.equal(listedNames.length, asked.length);
  const sessions = await until(async () => ((await listed()).length === asked.length ? listed() : null), "the list to show them (it is remembered for a second)");
  assert.deepEqual(sessions.map((s) => s.name).sort(), [...listedNames].sort());
  for (const name of ["work", "wo", 'notes and "ideas"', "it's $HOME `id`"]) assert.ok(listedNames.includes(name), name);
  assert.ok(listedNames.includes("dots.and:colons") || listedNames.includes("dots_and_colons"), listedNames.join(", "));
  const work = sessions.find((s) => s.name === "work")!;
  assert.deepEqual([work.windows, work.clients, work.sessionId, work.byTdz, work.cwd], [1, 0, null, false, socketDir]);
  assert.ok(!("id" in work), "tmux's ids are the server's business");
  assert.ok(Math.abs(Date.parse(work.createdAt) - Date.now()) < 60_000 && Date.parse(work.activityAt) >= Date.parse(work.createdAt) - 1000);

  // every one of them can be attached to, and each terminal shows its own session
  for (const name of listedNames) {
    const res = await server.api("POST", "/tmux/attach", { name, cols: 100, rows: 30 });
    assert.equal(res.status, 201, `${name}: ${JSON.stringify(res.body)}`);
    assert.deepEqual([res.body.tmux, res.body.agent, res.body.name], [{ name, role: "attach" }, "custom", `tmux · ${name}`]);
    const term = await terminal(res.body.id);
    // the marker of the session that was made under this name (known for the names tmux keeps as asked, or only swaps "." and ":" in)
    const index = asked.findIndex((a) => a === name || a.replace(/[.:]/g, "_") === name);
    if (index >= 0) await shows(term, `IN<${index}>`);
    else t.diagnostic(`this tmux lists ${JSON.stringify(asked.at(-1))} as ${JSON.stringify(name)}`);
    if (name === "wo") assert.ok(!term.screen().includes("IN<0>"), "attached to wo, not to work");
    await term.close();
    // STOP lets go: the tmux session stays, and TDZ keeps no stub of the window onto it
    assert.equal((await server.api("POST", `/sessions/${res.body.id}/stop`)).status, 200);
    await left(res.body.id);
    assert.ok(hasSession(name), `${name} survives TDZ letting go of it`);
  }
  for (const name of listedNames.filter((n) => n !== "work")) assert.equal((await server.api("POST", "/tmux/kill", { name })).status, 204, name);
  assert.deepEqual((await listed()).map((s) => s.name), ["work"]);
});

test("a tmux session named like another one's id, or ending in ';', is itself and nobody else: END and ATTACH never land on a neighbour", { skip }, async () => {
  // a session, and another one NAMED like tmux's id of the first ("$3"); then "work;" and "=x" beside "work" (which is there already)
  assert.ok(tmux("new-session", "-d", "-s", "victim", "-c", socketDir, `echo 'I am victim'; exec ${SH}`).ok);
  const impostor = idOf("victim");
  assert.match(impostor, /^\$\d+$/);
  assert.ok(tmux("new-session", "-d", "-s", impostor, "-c", socketDir, `echo 'I am named like an id'; exec ${SH}`).ok);
  assert.ok(tmux("new-session", "-d", "-s", "work\\;", "-c", socketDir, `exec ${SH}`).ok); // tmux reads "\;" as a ";" that belongs to the name
  assert.ok(tmux("new-session", "-d", "-s", "=x", "-c", socketDir, `exec ${SH}`).ok);
  await until(async () => (await listed()).length === 5, "the list to show them");
  assert.deepEqual((await listed()).map((s) => s.name).sort(), [impostor, "=x", "victim", "work", "work;"].sort());

  // ATTACH to the one named like the id: its own screen, not the session tmux knows by that id
  const attached = await server.api("POST", "/tmux/attach", { name: impostor, cols: 100, rows: 30 });
  assert.equal(attached.status, 201);
  const term = await terminal(attached.body.id);
  await shows(term, "I am named like an id");
  assert.ok(!term.screen().includes("I am victim"));
  await term.close();
  // END the one named like the id: it goes (and the window onto it with it), "victim" stays
  assert.equal((await server.api("POST", "/tmux/kill", { name: impostor })).status, 204);
  await left(attached.body.id);
  assert.deepEqual(names().sort(), ["=x", "victim", "work", "work;"]);
  // END "work;": not "work"
  assert.equal((await server.api("POST", "/tmux/kill", { name: "work;" })).status, 204);
  assert.deepEqual(names().sort(), ["=x", "victim", "work"]);
  // names that are not in the list are not passed on to tmux at all
  for (const name of [impostor, idOf("work"), "work;", "work\\;", "=work", "wor", "=x ", "%0", "@0"]) assert.equal((await server.api("POST", "/tmux/kill", { name })).status, 404, name);
  for (const name of [impostor, "=victim", "victim:0"]) assert.equal((await server.api("POST", "/tmux/attach", { name })).status, 404, name);
  assert.deepEqual(names().sort(), ["=x", "victim", "work"]);
  assert.equal((await server.api("POST", "/tmux/kill", { name: "=x" })).status, 204);
  assert.equal((await server.api("POST", "/tmux/kill", { name: "victim" })).status, 204);
  assert.deepEqual(names(), ["work"]);
});

test("attach, type, see the answer; one TDZ session per tmux session; attached again later, the same screen is there; ending the tmux session ends it for good", { skip }, async () => {
  const first = await server.api("POST", "/tmux/attach", { name: "work", cols: 100, rows: 30 });
  assert.equal(first.status, 201);
  // asking again — also twice at the same moment — gives the running one
  const [second, third] = await Promise.all([server.api("POST", "/tmux/attach", { name: "work" }), server.api("POST", "/tmux/attach", { name: "work" })]);
  assert.deepEqual([second.status, second.body.id, third.status, third.body.id], [200, first.body.id, 200, first.body.id]);
  const term = await terminal(first.body.id);
  term.type("echo typed-$((6*7))\n");
  await shows(term, "typed-42");
  const work = await until(async () => (await listed()).find((s) => s.name === "work" && s.clients === 1), "the tmux list to count the client");
  assert.equal(work.sessionId, first.body.id);
  // what the session says is what is in the tmux session — not tmux's status line, clock and all
  await until(async () => (await sessionNow(first.body.id)).lastLine.includes("typed-42"), "the last line to be the shell's");

  // detached from inside (what prefix-d does): the window onto it is gone from TDZ, the tmux session is not
  assert.ok(tmux("detach-client", "-s", idOf("work")).ok);
  await left(first.body.id);
  assert.deepEqual((await term.closed).code, 4404);
  assert.ok(hasSession("work"));
  await until(async () => (await listed()).find((s) => s.name === "work")!.clients === 0, "tmux to notice the client is gone");
  assert.equal((await listed()).find((s) => s.name === "work")!.sessionId, null);

  const again = await server.api("POST", "/tmux/attach", { name: "work", cols: 100, rows: 30 });
  assert.deepEqual([again.status, again.body.tmux, again.body.name], [201, { name: "work", role: "attach" }, "tmux · work"]);
  const back = await terminal(again.body.id);
  await shows(back, "typed-42"); // what was on the screen before is there again
  await back.close();

  assert.equal((await server.api("POST", "/tmux/kill", { name: "work" })).status, 204);
  await left(again.body.id);
  assert.ok(!hasSession("work"));
});

test("with the tmux setting on, a session's command runs inside tmux — in its folder, whatever that is called — with the session's environment; its exit code and last screen come back", { skip }, async () => {
  assert.equal((await server.api("PATCH", "/settings", { tmux: true })).body.tmux, true);
  // folders named to make tmux (or a shell) do things: "#(…)" is a command to tmux, a trailing ";" ends one
  for (const folderName of ["fmt #(touch PWNED_TMUX_FMT) #{session_id} end", "semi;", "it's $(touch PWNED_SUBST) `touch PWNED_BT`"]) {
    const folder = join(socketDir, folderName);
    mkdirSync(folder);
    const command = 'echo "id=$TDZ_SESSION_ID token=${TDZ_SIGNAL_TOKEN:+set} url=$TDZ_URL inside=${TMUX:+yes}"; echo "here=$PWD"; read line; echo "the last words"; exit 7';
    const res = await server.api("POST", "/sessions", { command, cwd: folder, cols: 200, rows: 30 });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const session: Session = res.body;
    const name = `tdz-${session.id}`;
    assert.deepEqual([session.tmux, session.command, session.cwd], [{ name, role: "launch" }, command, folder]);
    const term = await terminal(session.id);
    await shows(term, `id=${session.id} token=set url=${server.origin} inside=yes`);
    await shows(term, `here=${folder}`);
    // (the list is remembered for a second: wait until it has the session, with its client)
    const mine = await until(async () => (await listed()).find((s) => s.name === name && s.clients === 1), "the tmux list to show it");
    assert.deepEqual([mine.byTdz, mine.sessionId, mine.clients, mine.cwd], [true, session.id, 1, folder]);
    assert.equal(mine.command, command, "the program it lists is the session's own command, not the script around it");
    // while it runs, its last line is its own — not tmux's status line
    await until(async () => (await sessionNow(session.id)).lastLine === `here=${folder}`.slice(0, 200), "the last line to be the command's");

    // the secret is in the private run script only: not in what the host was told to run, and so not on any command line
    const dir = join(server.dataDir, "sessions", session.id);
    const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as { args: string[]; cwd: string; env: Record<string, string> };
    const token = readFileSync(join(dir, "tmux-run.sh"), "utf8").match(/TDZ_SIGNAL_TOKEN=(\S+)/)![1]!;
    assert.ok(token.length >= 20 && !JSON.stringify(meta).includes(token) && meta.env.TDZ_SESSION_ID === undefined);
    assert.ok(!spawnSync("ps", ["-A", "-o", "args="], { encoding: "utf8" }).stdout.includes(token));
    // and tmux was given nothing but fixed text, the session's made-up name and the script's path in TDZ's own folder;
    // the client was started in the session's folder, which tmux is never told in words
    assert.deepEqual([meta.args.slice(-5), meta.cwd], [["new-session", "-A", "-s", name, `exec /bin/sh ${dir}/tmux-run.sh`], folder]);

    // a second window (prefix-c, as typed): it opens in the session's folder — not in TDZ's directory for the session,
    // beside the run script with its environment and token
    term.type(prefixKey + "c");
    await until(() => tmux("list-windows", "-t", idOf(name), "-F", "#{window_id}").out.split("\n").length === 2, "the second window");
    term.type('echo "win2=$PWD"\n');
    await shows(term, `win2=${folder}`);
    const paths = tmux("list-panes", "-s", "-t", idOf(name), "-F", "#{pane_current_path}").out.split("\n");
    assert.ok(paths.length === 2 && paths.every((path) => path === folder || path === ""), JSON.stringify(paths)); // ("": a tmux that does not say)
    term.type("exit\n");
    await until(() => tmux("list-windows", "-t", idOf(name), "-F", "#{window_id}").out.split("\n").length === 1, "the second window to close");

    term.type("\n");
    const over = await ended(session.id);
    assert.deepEqual([over.status, over.exitCode, over.signal, over.lastLine], ["exited", 7, null, "the last words"]);
    assert.ok(!hasSession(name));
    await term.close();
    // its final screen is what the command left, not tmux's "[exited]"
    const final = await terminal(session.id);
    await shows(final, "the last words");
    assert.ok(final.screen().includes(`here=${folder}`) && !final.screen().includes("[exited]"), final.screen());
    await final.close();
    assert.deepEqual(readdirSync(folder), [], "nothing in the folder's name ran");
  }
  assert.deepEqual(readdirSync(socketDir).filter((entry) => entry.startsWith("PWNED")), []);
  assert.ok(!existsSync(join(server.home, "PWNED_TMUX_FMT")));

  // the fake claude starts there like anywhere else
  const claude = await server.api("POST", "/sessions", { command: "claude --dangerously-skip-permissions", cwd: socketDir, cols: 120, rows: 30 });
  assert.deepEqual([claude.status, claude.body.fake, claude.body.tmux?.role], [201, true, "launch"]);
  const banner = await terminal(claude.body.id);
  await shows(banner, "cwd: ");
  await banner.close();
  assert.equal((await server.api("POST", `/sessions/${claude.body.id}/kill`)).status, 200);
  await ended(claude.body.id);
  assert.ok(!hasSession(`tdz-${claude.body.id}`));
});

test("a session that plants pipes where TDZ's run script writes does not hold its own ending up: it ends, with its code and last words", { skip }, async () => {
  const command = `d="${server.dataDir}/sessions/$TDZ_SESSION_ID"; mkfifo "$d/tmux-screen.new" "$d/tmux-screen" "$d/tmux-exit" "$d/tmux-end"; echo "planted $?"; exit 4`;
  const res = await server.api("POST", "/sessions", { command, cwd: socketDir, cols: 100, rows: 30 });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const over = await ended(res.body.id);
  assert.deepEqual([over.status, over.exitCode, over.signal, over.lastLine], ["exited", 4, null, "planted 0"]);
  assert.ok(!hasSession(`tdz-${res.body.id}`));
});

test("a terminal that is open when a session inside tmux ends is shown the real ending: the pane's last screen and how it ended — not tmux's \"[exited]\" and the client's code 0", { skip }, async () => {
  const open = async (command: string) => {
    const res = await server.api("POST", "/sessions", { command, cwd: socketDir, cols: 100, rows: 30 });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const term = await terminal(res.body.id);
    await shows(term, "the agent's last words");
    return { id: res.body.id as string, term };
  };
  const ending = async (term: TermClient) => {
    const exit = await term.waitFor("exit");
    const last = lastSnapshot(term);
    assert.equal(term.messages.at(-1), exit, "nothing after the exit");
    assert.equal(term.messages.at(-2), last, "the final screen comes right before it");
    return { exit: [exit.exitCode, exit.signal], screen: last.data, session: [last.session.status, last.session.exitCode, last.session.signal, last.session.lastLine] };
  };

  // STOP, with the terminal open
  const stopped = await open('echo "the agent\'s last words"; sleep 300');
  assert.equal((await server.api("POST", `/sessions/${stopped.id}/stop`)).status, 200);
  const afterStop = await ending(stopped.term);
  assert.deepEqual([afterStop.exit, afterStop.session], [[null, "SIGHUP"], ["exited", null, "SIGHUP", "the agent's last words"]]);
  assert.ok(afterStop.screen.includes("the agent's last words") && !afterStop.screen.includes("[exited]"), afterStop.screen);
  assert.equal(stopped.term.output(), "", "and nothing of the tmux client's own goodbye after it");
  await stopped.term.close();

  // KILL
  const killed = await open('echo "the agent\'s last words"; sleep 300');
  assert.equal((await server.api("POST", `/sessions/${killed.id}/kill`)).status, 200);
  const afterKill = await ending(killed.term);
  assert.deepEqual([afterKill.exit, afterKill.session.slice(0, 3)], [[null, "SIGKILL"], ["exited", null, "SIGKILL"]]);
  assert.ok(afterKill.screen.includes("the agent's last words") && !afterKill.screen.includes("[exited]"), afterKill.screen);
  await killed.term.close();

  // it ends by itself, with a second terminal looking on
  const own = await open('echo "the agent\'s last words"; read line; echo "bye $line"; exit 3');
  const second = await terminal(own.id);
  own.term.type("now\n");
  for (const term of [own.term, second]) {
    const after = await ending(term);
    assert.deepEqual([after.exit, after.session], [[3, null], ["exited", 3, null, "bye now"]]);
    assert.ok(after.screen.includes("bye now") && !after.screen.includes("[exited]"), after.screen);
    await term.close();
  }
});

test("tmux's status line — at the bottom, at the top, two rows, or off — is found out before a session starts, and is never what the session says", { skip }, async () => {
  assert.ok(tmux("new-session", "-d", "-s", "keeper", "-c", socketDir, `exec ${SH}`).ok); // a tmux server to ask
  const cases: [string[][], { top: number; bottom: number }][] = [
    [[["status", "on"], ["status-position", "bottom"]], { top: 0, bottom: 1 }],
    [[["status-position", "top"]], { top: 1, bottom: 0 }],
    [[["status", "2"]], { top: 2, bottom: 0 }],
    [[["status", "off"]], { top: 0, bottom: 0 }],
  ];
  try {
    for (const [options, chrome] of cases) {
      for (const [name, value] of options) assert.ok(tmux("set-option", "-g", name!, value!).ok, `${name} ${value}`);
      const res = await server.api("POST", "/sessions", { command: 'echo "the agent speaks"; sleep 300', cwd: socketDir, cols: 100, rows: 30 });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const meta = JSON.parse(readFileSync(join(server.dataDir, "sessions", res.body.id, "meta.json"), "utf8")) as { chrome?: object };
      assert.deepEqual(meta.chrome, chrome, JSON.stringify(options));
      await until(async () => (await sessionNow(res.body.id)).lastLine === "the agent speaks", `the agent's line with ${JSON.stringify(options)}`);
      assert.equal((await server.api("POST", `/sessions/${res.body.id}/kill`)).status, 200);
      await ended(res.body.id);
    }
  } finally {
    tmux("set-option", "-g", "status", "on");
    tmux("set-option", "-g", "status-position", "bottom");
    await server.api("POST", "/tmux/kill", { name: "keeper" });
  }
});

test("STOP and KILL end the tmux session and what ran in it — also a program that ignores hang-up and terminate, also after a rename", { skip }, async () => {
  const run = async (command: string) => {
    const res = await server.api("POST", "/sessions", { command, cwd: socketDir, cols: 100, rows: 30 });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const term = await terminal(res.body.id);
    await shows(term, "ready");
    await term.close();
    const pids = panePids(`tdz-${res.body.id}`);
    assert.equal(pids.length, 1);
    const tree = await growTree(new Map(), pids, process.env);
    assert.ok(tree && tree.size >= 2, "the run script and the command under it");
    return { id: res.body.id as string, name: `tdz-${res.body.id}`, pids: [...tree.keys()] };
  };

  const polite = await run("echo ready; sleep 300");
  assert.equal((await server.api("POST", `/sessions/${polite.id}/stop`)).status, 200);
  const stopped = await ended(polite.id);
  assert.deepEqual([stopped.status, stopped.exitCode, stopped.signal, stopped.lastLine], ["exited", null, "SIGHUP", "ready"]); // reads as stopped, with its own last line
  assert.ok(!hasSession(polite.name));
  await until(() => polite.pids.every(isGone), "the processes to be gone");

  const stubborn = await run('trap "" HUP TERM; echo ready; while :; do sleep 1; done');
  assert.equal((await server.api("POST", `/sessions/${stubborn.id}/stop`)).status, 200);
  assert.equal((await ended(stubborn.id)).signal, "SIGHUP");
  assert.ok(!hasSession(stubborn.name));
  assert.ok(!stubborn.pids.every(isGone), "hang-up alone did not end it");
  await until(() => stubborn.pids.every(isGone), "the kill two steps later", 20 * STEP_MS);

  const killed = await run('trap "" HUP TERM; echo ready; while :; do sleep 1; done');
  assert.equal((await server.api("POST", `/sessions/${killed.id}/kill`)).status, 200);
  assert.equal((await ended(killed.id)).signal, "SIGKILL");
  await until(() => killed.pids.every(isGone), "the processes to be gone at once", STEP_MS);
  assert.ok(!hasSession(killed.name));

  // somebody renames the tmux session (prefix-$, or the agent itself): it is still this session, and STOP still ends it
  const renamed = await run("echo ready; sleep 300");
  await until(() => existsSync(join(server.dataDir, "sessions", renamed.id, "tmux-id")), "tmux's id for it to be noted");
  assert.ok(tmux("rename-session", "-t", idOf(renamed.name), "renamed-by-person").ok);
  await until(async () => (await listed()).some((s) => s.name === "renamed-by-person"), "the new name in the list");
  assert.deepEqual((await listed()).filter((s) => s.name === "renamed-by-person").map((s) => [s.sessionId, s.byTdz]), [[renamed.id, true]]);
  // the session's own record follows the name (what "tmux attach -t …" copied from the app says), and attaching by the new name is this session, not a twin
  assert.deepEqual((await sessionNow(renamed.id)).tmux, { name: "renamed-by-person", role: "launch" });
  const byNewName = await server.api("POST", "/tmux/attach", { name: "renamed-by-person" });
  assert.deepEqual([byNewName.status, byNewName.body.id], [200, renamed.id]);
  assert.equal((await server.api("GET", "/sessions")).body.filter((s: Session) => s.tmux?.name === "renamed-by-person").length, 1);
  assert.equal((await server.api("POST", "/tmux/attach", { name: renamed.name })).status, 404, "its old name is nobody's");
  assert.equal((await server.api("POST", `/sessions/${renamed.id}/stop`)).status, 200);
  assert.equal((await ended(renamed.id)).signal, "SIGHUP");
  assert.ok(!hasSession("renamed-by-person"));
  await until(() => renamed.pids.every(isGone), "the renamed session's processes to be gone");

  // ending TDZ's own tmux session from the tmux side of the app is a stop like any other
  const viaTmux = await run("echo ready; sleep 300");
  assert.equal((await server.api("POST", "/tmux/kill", { name: viaTmux.name })).status, 204);
  assert.equal((await ended(viaTmux.id)).signal, "SIGHUP");
  await until(() => viaTmux.pids.every(isGone), "the processes to be gone");
});

test("detached from inside tmux: the session goes on — same id, still running, the open terminal simply gets its screen again; the command's end is still learned", { skip }, async () => {
  const res = await server.api("POST", "/sessions", { command: 'echo "marker-$((40+2))"; read line; echo "got=$line"; exit 3', cwd: socketDir, name: "night shift", cols: 100, rows: 30 });
  const name = `tdz-${res.body.id}`;
  const term = await terminal(res.body.id);
  await shows(term, "marker-42");

  assert.ok(tmux("detach-client", "-s", idOf(name)).ok); // what prefix-d does
  // the terminal that was open is not told the session ended: it gets the screen afresh from the new client
  await until(() => term.messages.filter((message) => message.t === "snapshot").length >= 2, "a fresh screen on the same socket", 15_000);
  assert.ok(!term.messages.some((message) => message.t === "exit"));
  const now = await sessionNow(res.body.id);
  assert.deepEqual([now.status, now.id, now.name, now.tmux, now.exitedAt], ["running", res.body.id, "night shift", { name, role: "launch" }, null]);
  await until(async () => (await listed()).find((s) => s.name === name)?.clients === 1, "tmux to count the new client");
  assert.equal((await listed()).find((s) => s.name === name)!.sessionId, res.body.id);
  assert.equal((await server.api("GET", "/sessions")).body.filter((s: Session) => s.tmux?.name === name).length, 1);
  // attaching from the tmux list gives this very session, never a twin
  const fromList = await server.api("POST", "/tmux/attach", { name });
  assert.deepEqual([fromList.status, fromList.body.id], [200, res.body.id]);
  // and a RESTART is refused like for any running session
  assert.equal((await server.api("POST", `/sessions/${res.body.id}/restart`)).status, 409);

  // typing goes on working, through the new client
  term.type("hello\n");
  const over = await ended(res.body.id);
  assert.deepEqual([over.status, over.exitCode, over.signal, over.lastLine], ["exited", 3, null, "got=hello"]);
  assert.ok(!hasSession(name));
  const exit = await term.waitFor("exit");
  assert.deepEqual([exit.exitCode, exit.signal], [3, null], "the command's own code, not the tmux client's");
  assert.ok(lastSnapshot(term).data.includes("got=hello"));
  await term.close();
  // nothing left to attach to: a restart now starts the command afresh — a new session, by today's settings
  assert.equal((await server.api("PATCH", "/settings", { tmux: false })).body.tmux, false);
  const fresh = await server.api("POST", `/sessions/${res.body.id}/restart`);
  assert.deepEqual([fresh.status, fresh.body.tmux, fresh.body.id !== res.body.id], [201, null, true]);
  assert.equal((await server.api("POST", `/sessions/${fresh.body.id}/kill`)).status, 200);
  await ended(fresh.body.id);
});

test("a session whose tmux clients keep ending reads 'detached' — and is still heard: its signals count, its card is settled when tmux no longer has it", { skip }, async () => {
  assert.equal((await server.api("PATCH", "/settings", { tmux: true })).body.tmux, true);
  const res = await server.api("POST", "/sessions", { command: 'echo "working"; read line; echo "done: $line"; exit 0', cwd: socketDir, cols: 100, rows: 30 });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const id: string = res.body.id;
  const name = `tdz-${id}`;
  const token = readFileSync(join(server.dataDir, "sessions", id, "tmux-run.sh"), "utf8").match(/TDZ_SIGNAL_TOKEN=(\S+)/)![1]!;
  const signal = (kind: string, message: string) => server.api("POST", "/signal", { sessionId: id, token, kind, message });
  await until(async () => (await listed()).find((s) => s.name === name)?.clients === 1, "its first client");
  assert.equal((await signal("turn-done", "finished the first part")).status, 204);

  // its client is detached again and again (a tmux that cannot keep one): after a few new ones TDZ stops attaching
  const hostPid = () => (JSON.parse(readFileSync(join(server.dataDir, "sessions", id, "state.json"), "utf8")) as { hostPid: number; status: string });
  const clients = () => tmux("list-clients", "-t", idOf(name), "-F", "#{client_name}").out.split("\n").filter(Boolean).length;
  for (let round = 0; round < 10 && (await sessionNow(id)).status === "running"; round++) {
    const host = hostPid().hostPid;
    await until(() => clients() === 1, "a client to detach");
    await delay(150); // (as a person would: not in the very moment the client appears)
    tmux("detach-client", "-s", idOf(name));
    await until(async () => (await sessionNow(id)).status !== "running" || (hostPid().hostPid !== host && hostPid().status === "running"), "the next client, or the verdict", 15_000);
  }
  const detached = await sessionNow(id);
  assert.deepEqual([detached.status, detached.exitCode, detached.signal], ["exited", null, null]);
  // (a client detached the moment it is there "ended at once"; either way TDZ has stopped attaching new ones)
  assert.match(detached.lastLine, new RegExp(`^detached — still running in tmux as ${name} \\(its tmux client (keeps ending|ended at once)\\)$`));
  assert.deepEqual([detached.attention?.kind, detached.attention?.message], ["turn-done", "finished the first part"], "YOUR TURN stands");
  assert.ok(hasSession(name));
  // the agent in there asks something: heard, though TDZ has no client on it
  assert.equal((await signal("needs-input", "may I run the tests?")).status, 204);
  assert.deepEqual([(await sessionNow(id)).attention?.kind, (await sessionNow(id)).attention?.message], ["needs-input", "may I run the tests?"]);
  // the list says whose it is, and still offers it
  await until(async () => (await listed()).some((s) => s.name === name), "the list");
  assert.deepEqual((await listed()).filter((s) => s.name === name).map((s) => [s.byTdz, s.sessionId, s.command]), [[true, null, detached.command]]);

  // it ends in tmux while TDZ is not attached (here: ended from outside): the next look at the tmux list settles the card
  assert.ok(tmux("kill-session", "-t", idOf(name)).ok);
  await until(async () => !(await listed()).some((s) => s.name === name), "the list without it");
  const over = await until(async () => ((await sessionNow(id)).lastLine.startsWith("detached") ? null : sessionNow(id)), "the card to stop saying 'still running in tmux'");
  assert.deepEqual([over.status, over.attention], ["exited", null]);
  assert.equal((await signal("needs-input", "anyone?")).status, 403);
  assert.equal((await server.api("DELETE", `/sessions/${id}`)).status, 204);
  assert.equal((await server.api("PATCH", "/settings", { tmux: false })).body.tmux, false);
});

test("the TDZ server restarts while a session runs inside tmux — and its host is gone when it comes back: still the same session, attached again", { skip }, async () => {
  assert.equal((await server.api("PATCH", "/settings", { tmux: true })).body.tmux, true);
  const res = await server.api("POST", "/sessions", { command: 'echo "before-restart"; read line; exit 5', cwd: socketDir, cols: 100, rows: 30 });
  const other = await server.api("POST", "/sessions", { command: 'echo "second one"; read line; exit 6', cwd: socketDir, cols: 100, rows: 30 });
  const name = `tdz-${res.body.id}`;
  const { dataDir, home } = server;
  const seen = await terminal(other.body.id);
  await shows(seen, "second one");
  await seen.close();
  const hostOfOther = (JSON.parse(readFileSync(join(dataDir, "sessions", other.body.id, "state.json"), "utf8")) as { hostPid: number }).hostPid;
  await server.close();
  process.kill(hostOfOther, "SIGKILL"); // one of them loses its host (and with it its tmux client) while nobody is looking
  server = await start({ dataDir, home });
  for (const id of [res.body.id, other.body.id]) assert.equal((await sessionNow(id)).status, "running", id);
  await until(async () => (await listed()).filter((s) => s.byTdz).every((s) => s.clients === 1), "both to have a client again");
  assert.deepEqual((await listed()).filter((s) => s.name === name).map((s) => [s.clients, s.sessionId]), [[1, res.body.id]]);
  const term = await terminal(res.body.id);
  await shows(term, "before-restart");
  term.type("\n");
  assert.equal((await ended(res.body.id)).exitCode, 5);
  await term.close();
  const back = await terminal(other.body.id);
  await shows(back, "second one");
  back.type("\n");
  assert.equal((await ended(other.body.id)).exitCode, 6);
  await back.close();
  assert.equal((await server.api("PATCH", "/settings", { tmux: false })).body.tmux, false);
});

test("resizing the terminal resizes the tmux client", { skip }, async () => {
  assert.ok(tmux("new-session", "-d", "-s", "sized", "-c", socketDir).ok);
  const res = await server.api("POST", "/tmux/attach", { name: "sized", cols: 90, rows: 25 });
  const term = await terminal(res.body.id);
  const clientSize = () => tmux("list-clients", "-F", "#{client_session}:#{client_width}x#{client_height}").out.split("\n").find((line) => line.startsWith("sized:"));
  await until(() => clientSize() === "sized:90x25", "the client at its first size");
  term.resize(132, 43);
  await until(() => clientSize() === "sized:132x43", "the client at the new size");
  await term.close();
  assert.equal((await server.api("POST", "/tmux/kill", { name: "sized" })).status, 204);
  await left(res.body.id);
});

test("the pane a session shows, as text: its history too, wrapped lines in one piece, in both roles, and of the session the client is on", { skip }, async () => {
  const history = 'i=1; while [ $i -le 200 ]; do echo "row $i"; i=$((i+1)); done; echo "' + "long ".repeat(30) + 'end"';
  assert.ok(tmux("new-session", "-d", "-s", "paned", "-x", "60", "-y", "20", "-c", socketDir, `${history}; exec ${SH}`).ok);
  const paneOf = (id: string, more = "") => server.api("GET", `/tmux/pane?session=${id}${more}`);
  const attached = (await server.api("POST", "/tmux/attach", { name: "paned", cols: 60, rows: 20 })).body as Session;
  const term = await terminal(attached.id);
  await shows(term, "end");
  const lines = async (id: string, more = "") => ((await paneOf(id, more)).body.text as string).split("\n").map((line) => line.trimEnd());
  const all = await lines(attached.id);
  assert.deepEqual([all[0], all[199], all[200]], ["row 1", "row 200", "long ".repeat(30) + "end"]);
  const some = await lines(attached.id, "&lines=10");
  assert.ok(some.length < 40 && !some.includes("row 1") && some.includes("row 200"), "no more than was asked for");

  // where its panes are
  const layout = async (id: string) => (await server.api("GET", `/tmux/layout?session=${id}`)).body.panes;
  assert.deepEqual(await layout(attached.id), [{ left: 0, top: 0, width: 60, height: 19 }]);
  assert.ok(tmux("split-window", "-h", "-l", "20", "-t", idOf("paned"), SH).ok);
  assert.deepEqual(await layout(attached.id), [{ left: 0, top: 0, width: 39, height: 19 }, { left: 40, top: 0, width: 20, height: 19 }]);
  assert.ok(tmux("resize-pane", "-Z", "-t", idOf("paned")).ok);
  assert.deepEqual(await layout(attached.id), [{ left: 0, top: 0, width: 60, height: 19 }]);

  // the client goes to another session: that one's pane is what the person is looking at
  assert.ok(tmux("new-session", "-d", "-s", "elsewhere", "-c", socketDir, `echo over-here; exec ${SH}`).ok);
  const client = tmux("list-clients", "-F", "#{client_session}:#{client_name}").out.split("\n").find((line) => line.startsWith("paned:"))!.slice(6);
  assert.ok(tmux("switch-client", "-c", client, "-t", idOf("elsewhere")).ok);
  await until(async () => (await lines(attached.id)).includes("over-here"), "the other session's text");
  await term.close();
  for (const name of ["paned", "elsewhere"]) assert.equal((await server.api("POST", "/tmux/kill", { name })).status, 204);
  await left(attached.id);

  // a session TDZ starts in tmux; one that is not in tmux, one that is over, one that never was
  assert.equal((await server.api("PATCH", "/settings", { tmux: true })).body.tmux, true);
  const launched = (await server.api("POST", "/sessions", { command: `${history}; read line`, cwd: socketDir, cols: 60, rows: 20 })).body as Session;
  await until(async () => (await paneOf(launched.id)).status === 200 && (await lines(launched.id)).includes("long ".repeat(30) + "end"), "the text of the launched session");
  assert.equal((await lines(launched.id))[0], "row 1");
  assert.equal((await server.api("PATCH", "/settings", { tmux: false })).body.tmux, false);
  const plain = (await server.api("POST", "/sessions", { command: "sleep 30", cwd: socketDir })).body as Session;
  assert.equal((await paneOf(plain.id)).status, 409);
  await server.api("POST", `/sessions/${plain.id}/kill`);
  await server.api("POST", `/sessions/${launched.id}/kill`);
  await ended(launched.id);
  assert.equal((await paneOf(launched.id)).status, 409);
  assert.equal((await paneOf("nobody")).status, 404);
  for (const more of ["&lines=-1", "&lines=5001", "&lines=x", "&lines=1&lines=2"]) assert.equal((await paneOf(plain.id, more)).status, 400, more);
  assert.equal((await server.api("GET", "/tmux/pane")).status, 400);
  assert.equal((await server.api("GET", `/tmux/layout?session=${plain.id}`)).status, 409);
  assert.equal((await server.api("GET", "/tmux/layout")).status, 400);
});

test("titles and folders come from the pane, in both roles: a program's title is shown until the shell is back, a shell is where it was taken, an agent where it was started", { skip }, async () => {
  const there = join(server.home, "there and: back");
  mkdirSync(there);
  const real = realpathSync(there);
  tmux("new-session", "-d", "-s", "walk", "-c", server.home, SH);
  const window = (await server.api("POST", "/tmux/attach", { name: "walk" })).body as Session;
  await server.api("PATCH", "/settings", { tmux: true });
  const shell = (await server.api("POST", "/sessions", { command: "", cwd: server.home })).body as Session;
  const agent = (await server.api("POST", "/sessions", { command: "sh -c 'cd /; printf \"\\033]2;\\342\\234\\263 Fix the login\\007working\"; exec sleep 60'", cwd: server.home })).body as Session;
  await server.api("PATCH", "/settings", { tmux: false });
  await until(async () => (await sessionNow(agent.id)).title === "Fix the login", "the title of the launched one", 15_000);
  assert.equal((await sessionNow(agent.id)).cwd, server.home);
  for (const { id, name } of [window, shell]) {
    const term = await terminal(id);
    term.type(`cd '${there}'; printf '\\033]2;\\342\\234\\263 Write the tests\\007'; cat\r`);
    await until(async () => (await sessionNow(id)).title === "Write the tests", "the program's title", 15_000);
    term.type("\x03");
    await until(async () => (await sessionNow(id)).folder === real, "the folder", 15_000);
    const now = await sessionNow(id);
    assert.deepEqual([now.title, now.cwd, now.name], [null, id === shell.id ? server.home : window.cwd, id === shell.id ? "shell · there and: back" : name]);
    term.close();
  }
  for (const { id } of [window, shell, agent]) await server.api("POST", `/sessions/${id}/kill`);
  tmux("kill-session", "-t", idOf("walk"));
});

test("no tmux on the machine: the status says why, the setting cannot be turned on, attach and kill are refused, sessions start as ever", async () => {
  const missing = join(socketDir, "no-tmux-here");
  const plain = await startTestServer({ config: { TDZ_TMUX: missing } });
  try {
    const reason = `tmuxPath is set to ${missing}, which is not an executable file`;
    assert.deepEqual((await plain.api("GET", "/tmux")).body, { status: { available: false, version: null, path: null, reason, prefix: null }, sessions: [] });
    const on = await plain.api("PATCH", "/settings", { tmux: true });
    assert.deepEqual([on.status, on.body.reason], [400, `tmux cannot be turned on: ${reason}`]);
    assert.equal((await plain.api("GET", "/settings")).body.tmux, false, "on by default is not on");
    for (const path of ["/tmux/attach", "/tmux/kill"]) {
      const res = await plain.api("POST", path, { name: "work" });
      assert.deepEqual([res.status, /tmux is not available/.test(res.body.reason)], [409, true], path);
    }
    const started = await plain.api("POST", "/sessions", { command: "echo plain; sleep 30", cwd: plain.home });
    assert.deepEqual([started.status, started.body.tmux, started.body.status], [201, null, "running"]);
    assert.equal((await plain.api("POST", `/sessions/${started.body.id}/kill`)).status, 200);
    assert.equal((await plain.api("PATCH", "/settings", { tmux: false })).status, 200);
  } finally {
    await plain.destroy();
  }
});
