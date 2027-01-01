// The parts of tmux support that need no tmux: reading its list, finding it, its prefix key, how a session ended.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromeFromOptions, chromeOf } from "../src/tmux/chrome.ts";
import { createTmux } from "../src/tmux/index.ts";
import { DETAILS_FORMAT, PANES_FORMAT, parseClients, parseDetails, parseIds, parseLayout, parsePanes, parsePanesShown } from "../src/tmux/list.ts";
import { locateTmux, optionFromConfig, prefixFromConfig } from "../src/tmux/locate.ts";
import { DETACHED_PREFIX, detachedLine, rememberTmux, rememberedTmux } from "../src/tmux/launch.ts";
import { tmuxEnding } from "../src/tmux/outcome.ts";
import { tempDir } from "./helpers.ts";

test("what tmux says about a session is read for that session alone: odd names and folders cannot pose as other rows", () => {
  assert.deepEqual(parseIds("$0\n$12\n$3\r\n"), ["$0", "$12", "$3"]);
  // a list is ids and nothing else: a name or folder that got in there (it cannot, but tmux is not trusted) is not a session
  assert.deepEqual(parseIds("$1\nwork\n$x\n $2\n$2:evil\n\n$1\nno server running on /tmp/tmux-501/default\n"), ["$1"]);

  const read = (id: string, text: string) => {
    const session = parseDetails(id, text);
    return session && [session.name, session.windows, session.clients, session.command, session.cwd];
  };
  assert.deepEqual(DETAILS_FORMAT.split("\n").map((part) => part.split(":").length), [6, 2]);
  assert.deepEqual(read("$1", "$1:2:1:1796234516:1796234999:work\nzsh:/Users/me/projects/app\n"), ["work", 2, 1, "zsh", "/Users/me/projects/app"]);
  assert.deepEqual(read("$2", '$2:1:0:1796234516:1796234516:notes and "ideas" it\'s $HOME \\ *\nnode:/Users/me/My Documents/a:b/c\n'), ['notes and "ideas" it\'s $HOME \\ *', 1, 0, "node", "/Users/me/My Documents/a:b/c"]);
  assert.deepEqual(read("$3", "$3:3:2:1796234516:1796234520:ünï ✓ 日本\nclaude:/Users/me/ünï\n"), ["ünï ✓ 日本", 3, 2, "claude", "/Users/me/ünï"]);
  assert.deepEqual(read("$4", "$4:1:0:1796234516:1796234516:$0\nmy:tool:/srv/x\n"), ["$0", 1, 0, "my:tool", "/srv/x"]);
  assert.deepEqual(read("$5", "$5:1:0:1796234516:1796234516:work;\nssh:\n"), ["work;", 1, 0, "ssh", ""]);
  // tmux 3.7 keeps ":" and "." in a name
  assert.deepEqual(read("$8", "$8:1:0:1796234516:1796234516:dots.and:colons:/x\nsh:/srv/a:b\n"), ["dots.and:colons:/x", 1, 0, "sh", "/srv/a:b"]);
  // a folder with a line break in its name stays one folder of one session — it does not become a row called "$0"
  assert.deepEqual(read("$6", "$6:1:0:1700000000:1700000000:real\nbash:/tmp/x\n$0:1:0:1700000000:1700000000:vim:/home/me\n"), ["real", 1, 0, "bash", "/tmp/x\n$0:1:0:1700000000:1700000000:vim:/home/me"]);
  // an answer about another session, or not an answer at all
  for (const text of ["$7:1:0:1:1:other\nsh:/", "work: 1 windows (created Wed Dec  2 18:10:28 2026)", "$6:1:0:x:1:a\nsh:/", "$6:1:0:1:1:\nsh:/", ""]) assert.equal(parseDetails("$6", text), null, text);

  const times = parseDetails("$1", "$1:2:1:1796234516:1796234999:work\nzsh:/a")!;
  assert.deepEqual([times.createdAt, times.activityAt], ["2026-12-02T18:01:56.000Z", "2026-12-02T18:09:59.000Z"]);
  // a number no date can hold must not take the whole list down
  assert.deepEqual(parseDetails("$1", "$1:1:1:99999999999999999:1:a\nx:/")?.createdAt, "1970-01-01T00:00:00.000Z");
});

test("a session's panes: decimal process ids only, tmux's own pane ids, and which one is showing", () => {
  assert.equal(PANES_FORMAT, "#{pane_pid} #{pane_id} #{window_active}#{pane_active}#{pane_dead}");
  assert.deepEqual(parsePanes("4242 %0 110\n4300 %1 101\n4400 %7 01\n"), [{ pid: 4242, id: "%0", showing: true, dead: false }, { pid: 4300, id: "%1", showing: false, dead: true }, { pid: 4400, id: "%7", showing: false, dead: false }]);
  // what Number() would have let through as a pid to signal
  assert.deepEqual(parsePanes(["1e3 %0 11", "0x10 %1 11", " 12 %2 11", "1 %3 11", "0 %4 11", "-5 %5 11", "99999999999 %6 11", "abc %7 11", "77 $1 11", "78 %8", ""].join("\n")), []);
});

test("what each client's pane shows: a folder's name cannot pose as another client, whatever it holds", () => {
  const line = (pid: number, folder: string, command: string, title: string) => `${pid} ${Buffer.byteLength(folder)}:${folder}:${command}:${title}\n`;
  const odd = "/srv/日本: a\n4300 1:/:zsh:✳ planted";
  const text = line(4242, odd, "zsh", "✳ Fix: the login") + "nobody x\n4500\n4600 99999:/x:zsh:cut off\n" + line(4300, "", "", "") + line(4400, "/", "2.1.355", "1 2 3");
  assert.deepEqual([...parsePanesShown(text)], [
    [4242, { folder: odd, command: "zsh", title: "✳ Fix: the login" }],
    [4300, { folder: "", command: "", title: "" }],
    [4400, { folder: "/", command: "2.1.355", title: "1 2 3" }],
  ]);
  assert.equal(parsePanesShown("").size, 0);
});

test("which rows of a tmux client's screen are tmux's own", () => {
  assert.deepEqual(chromeOf("on", "bottom"), { top: 0, bottom: 1 });
  assert.deepEqual(chromeOf("off", "bottom"), { top: 0, bottom: 0 });
  assert.deepEqual(chromeOf("on", "top"), { top: 1, bottom: 0 });
  assert.deepEqual(chromeOf("3", "top", "bottom"), { top: 3, bottom: 1 });
  assert.deepEqual(chromeOf("2", "bottom", "top"), { top: 1, bottom: 2 });
  assert.deepEqual(chromeOf("garbage", "sideways", "?"), { top: 0, bottom: 1 }, "anything else: what tmux does by default");
  assert.deepEqual(chromeFromOptions("mouse on\nstatus 2\nstatus-interval 15\nstatus-position top\n"), { top: 2, bottom: 0 });
  assert.deepEqual(chromeFromOptions("status off\n"), { top: 0, bottom: 0 });
  assert.equal(chromeFromOptions("mouse on\nstatus-left x\n"), null);
});

/** A program that answers "-V" like tmux, at `path`. */
function fakeTmux(path: string, answer = "tmux 3.5a"): string {
  writeFileSync(path, `#!/bin/sh\n[ "$1" = "-V" ] || exit 1\necho "${answer}"\n`, { mode: 0o755 });
  return path;
}

test("tmux is found through the login shell's PATH — also when the server's own PATH does not have it", async () => {
  const home = tempDir();
  try {
    mkdirSync(join(home, "brew"));
    const tmux = fakeTmux(join(home, "brew", "tmux"));
    // the person's profile is where their PATH gets Homebrew; it also prints things, as profiles do
    writeFileSync(join(home, ".profile"), `PATH="${home}/brew:$PATH"\nexport PATH\necho "Welcome back"\necho /not/a/program\n`);
    const env = { HOME: home, SHELL: "/bin/sh", PATH: "/usr/bin:/bin" };
    assert.deepEqual(await locateTmux({ configured: null, env, usualPlaces: [] }), { path: tmux, version: "3.5a", features: false });
    // no shell to ask: the server's PATH and the usual places
    assert.deepEqual(await locateTmux({ configured: null, env: { HOME: home, PATH: "/usr/bin" }, accountShell: null, usualPlaces: [join(home, "brew")] }), { path: tmux, version: "3.5a", features: false });
    assert.deepEqual(await locateTmux({ configured: null, env: { HOME: home, PATH: `/usr/bin:${home}/brew` }, accountShell: null, usualPlaces: [] }), { path: tmux, version: "3.5a", features: false });
    // a shell that fails outright is not the end of the search either
    assert.deepEqual(await locateTmux({ configured: null, env: { HOME: home, SHELL: "/bin/false", PATH: "/usr/bin" }, usualPlaces: [join(home, "brew")] }), { path: tmux, version: "3.5a", features: false });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("no tmux: a reason the person can act on; a configured path is used as it is and never second-guessed", async () => {
  const home = tempDir();
  try {
    const env = { HOME: home, SHELL: "/bin/sh", PATH: "/usr/bin:/bin" };
    const none = await locateTmux({ configured: null, env: { ...env, PATH: join(home, "empty") }, usualPlaces: [join(home, "nothing-here")] });
    assert.equal(none.path, null);
    assert.match((none as { reason: string }).reason, /tmux was not found .* "tmuxPath"/);

    const odd = fakeTmux(join(home, "my-tmux"), "tmux-rs 0.0.3");
    assert.deepEqual(await locateTmux({ configured: odd, env }), { path: odd, version: "tmux-rs 0.0.3", features: false });
    assert.deepEqual(await locateTmux({ configured: fakeTmux(join(home, "next"), "tmux next-3.6"), env }), { path: join(home, "next"), version: "next-3.6", features: false });
    assert.deepEqual(await locateTmux({ configured: fakeTmux(join(home, "mute"), ""), env }), { path: join(home, "mute"), version: null, features: false });
    // "-T" (tmux 3.2 and later) is asked about, not guessed from the version: this one takes it
    writeFileSync(join(home, "new"), '#!/bin/sh\n[ "$1" = "-T" ] && shift 2\n[ "$1" = "-V" ] && echo "tmux 3.5a"\n', { mode: 0o755 });
    assert.deepEqual(await locateTmux({ configured: join(home, "new"), env }), { path: join(home, "new"), version: "3.5a", features: true });
    for (const bad of [join(home, "missing"), "tmux", home]) {
      assert.deepEqual(await locateTmux({ configured: bad, env }), { path: null, reason: `tmuxPath is set to ${bad}, which is not an executable file` });
    }
    writeFileSync(join(home, "broken"), "#!/bin/sh\nexit 3\n");
    chmodSync(join(home, "broken"), 0o755);
    assert.match(((await locateTmux({ configured: join(home, "broken"), env })) as { reason: string }).reason, /-V failed/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a tmux that prints nonsense breaks nothing: no sessions, no prefix key, a status line assumed at the bottom", async () => {
  const home = tempDir();
  try {
    // answers -V like tmux, and everything else with binary noise, an id that is not one, and a line break inside an answer
    const noisy = join(home, "tmux");
    writeFileSync(noisy, '#!/bin/sh\ncase "$*" in\n  *-V*) echo "tmux 3.5a";;\n  *list-sessions*) printf \'$1\\nwork\\n$x\\n$2:evil\\n\';;\n  *display-message*) printf \'\\001\\002garbage\\n$9:1:0:1:1:planted:sh:/\\n\';;\n  *) head -c 3000 /dev/urandom;;\nesac\n', { mode: 0o755 });
    const tmux = createTmux({ env: { PATH: "/usr/bin:/bin", HOME: home }, configuredPath: noisy, home, log: () => {} });
    const status = await tmux.status();
    assert.deepEqual([status.available, status.version, status.prefix], [true, "3.5a", null], "what it printed for the prefix is not a key: unknown");
    assert.deepEqual(await tmux.sessions(true), []);
    assert.equal(await tmux.has("work"), false);
    assert.equal(await tmux.kill("work"), false);
    assert.equal(await tmux.identify("work"), null);
    assert.deepEqual(await tmux.chrome("$1"), { top: 0, bottom: 1 });
    tmux.close();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the prefix key and the status line a new tmux server would have, from the person's configuration — read without ever waiting on it", () => {
  const home = tempDir();
  try {
    const conf = join(home, ".tmux.conf");
    assert.equal(prefixFromConfig(home, {}), "C-b"); // no configuration: tmux's default
    writeFileSync(conf, "set -g mouse on\n# set -g prefix C-x\nset -g prefix C-a\nunbind C-b\nset -g status off\n");
    assert.deepEqual([prefixFromConfig(home, {}), optionFromConfig(home, {}, "status", "on"), optionFromConfig(home, {}, "status-position", "bottom")], ["C-a", "off", "bottom"]);
    writeFileSync(conf, "set -g prefix C-a\n  set-option -gq prefix 'C-Space'  # mine\nset -g prefix2 C-x\nset -g status-position top\n");
    assert.deepEqual([prefixFromConfig(home, {}), optionFromConfig(home, {}, "status", "on"), optionFromConfig(home, {}, "status-position", "bottom")], ["C-Space", "on", "top"]);
    writeFileSync(conf, "set -g mouse on\n");
    assert.equal(prefixFromConfig(home, {}), "C-b");
    writeFileSync(conf, "set -g mouse on\nsource-file ~/.tmux/theme.conf\n");
    assert.equal(prefixFromConfig(home, {}), null, "set somewhere this does not look: unknown");
    // something else where the configuration should be — a pipe nobody writes to, a huge file: unknown, at once
    rmSync(conf);
    execFileSync("mkfifo", [conf]);
    const started = Date.now();
    assert.equal(prefixFromConfig(home, {}), null);
    assert.ok(Date.now() - started < 1000, "did not wait for a writer");
    rmSync(conf);
    writeFileSync(conf, "set -g prefix C-a\n" + "#".repeat(300 * 1024));
    assert.equal(prefixFromConfig(home, {}), null);
    rmSync(conf);
    mkdirSync(join(home, "xdg", "tmux"), { recursive: true });
    writeFileSync(join(home, "xdg", "tmux", "tmux.conf"), "set -g prefix M-a\n");
    assert.equal(prefixFromConfig(home, { XDG_CONFIG_HOME: join(home, "xdg") }), "M-a");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("how a tmux session's end reads: detached while tmux still has it, else by role and by what was left behind", () => {
  const dir = tempDir();
  try {
    const name = "tdz-abcdefghij";
    const facts = (over: object) => ({ name, role: "launch" as const, alive: false as boolean | null, sessionDir: dir, stopped: null, ...over });
    const exited = { status: "exited" as const, exitCode: 0, signal: null };
    const lost = { status: "lost" as const, exitCode: null, signal: null };
    const detached = (why?: string) => ({ status: "exited", exitCode: null, signal: null, lastLine: detachedLine(name, why), detached: true });
    assert.equal(detachedLine(name), "detached — still running in tmux as tdz-abcdefghij");
    assert.ok(detachedLine(name, "tmux did not answer").startsWith(DETACHED_PREFIX + " as tdz-abcdefghij ("));

    // tmux still has it: detached, whatever the client's end looked like — also when TDZ's own host died
    for (const role of ["launch", "attach"] as const) for (const client of [exited, lost, { ...exited, exitCode: 1 }]) assert.deepEqual(tmuxEnding(facts({ role, alive: true }), client), detached());
    // …and a STOP that did not end it is not called a stop
    assert.deepEqual(tmuxEnding(facts({ alive: true, stopped: "polite" }), exited), detached("stopping it did not end it"));
    // somebody else's session that is gone: the client's own end stands
    assert.deepEqual(tmuxEnding(facts({ role: "attach", name: "work" }), exited), { ...exited, lastLine: null, detached: false });
    assert.deepEqual(tmuxEnding(facts({ role: "attach", name: "work", alive: null }), lost), { ...lost, lastLine: null, detached: false });

    // TDZ's own, gone, no exit status left: over without a code — or lost with its host — or as TDZ stopped it
    assert.deepEqual(tmuxEnding(facts({}), exited), { status: "exited", exitCode: null, signal: null, lastLine: null, detached: false });
    assert.deepEqual(tmuxEnding(facts({}), lost), { ...lost, lastLine: null, detached: false });
    assert.deepEqual(tmuxEnding(facts({ stopped: "polite" }), exited), { status: "exited", exitCode: null, signal: "SIGHUP", lastLine: null, detached: false });
    assert.deepEqual(tmuxEnding(facts({ stopped: "now" }), exited), { status: "exited", exitCode: null, signal: "SIGKILL", lastLine: null, detached: false });
    // nothing could say and nothing shows it ended: not declared dead — and after a STOP not declared stopped
    assert.deepEqual(tmuxEnding(facts({ alive: null }), exited), detached("tmux did not answer"));
    assert.deepEqual(tmuxEnding(facts({ alive: null, stopped: "now" }), lost), detached("could not confirm that it stopped: tmux did not answer"));

    // the exit status the run script left decides, however the client went and whether or not tmux answers;
    // the last line is what its pane showed then
    writeFileSync(join(dir, "tmux-exit"), "7\n");
    writeFileSync(join(dir, "tmux-screen"), "building…\n\x1b[31merror: it broke\x1b[0m\n\n");
    for (const alive of [false, null]) for (const client of [exited, lost]) assert.deepEqual(tmuxEnding(facts({ alive }), client), { status: "exited", exitCode: 7, signal: null, lastLine: "error: it broke", detached: false });
    // …except when TDZ stopped it: then it reads as stopped, not as whatever a shell reported while its terminal went away
    assert.deepEqual(tmuxEnding(facts({ stopped: "polite" }), exited), { status: "exited", exitCode: null, signal: "SIGHUP", lastLine: "error: it broke", detached: false });
    assert.deepEqual(tmuxEnding(facts({ stopped: "now", alive: null }), lost), { status: "exited", exitCode: null, signal: "SIGKILL", lastLine: "error: it broke", detached: false });
    writeFileSync(join(dir, "tmux-exit"), "garbage");
    assert.deepEqual(tmuxEnding(facts({}), exited).exitCode, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("what TDZ notes of a tmux session it started is read back only when it is what TDZ writes", () => {
  const dir = tempDir();
  try {
    assert.equal(rememberedTmux(dir), null);
    rememberTmux(dir, { id: "$12", panes: [4242, 4300] });
    assert.deepEqual(rememberedTmux(dir), { id: "$12", panes: [4242, 4300] });
    assert.equal(statSync(join(dir, "tmux-id")).mode & 0o777, 0o600);
    for (const forged of ['{"id":"work;","panes":[4242]}', '{"id":"$1","panes":[]}', '{"id":"$1","panes":[1,0,-4,"9"]}', '{"id":"=x","panes":[5]}', "not json", "[]"]) {
      writeFileSync(join(dir, "tmux-id"), forged);
      assert.equal(rememberedTmux(dir), null, forged);
    }
    rmSync(join(dir, "tmux-id"));
    execFileSync("mkfifo", [join(dir, "tmux-id")]);
    assert.equal(rememberedTmux(dir), null);
    // …and writing over a pipe planted there does not wait for a reader: the note replaces it
    rememberTmux(dir, { id: "$3", panes: [77] });
    assert.deepEqual([rememberedTmux(dir), statSync(join(dir, "tmux-id")).isFile()], [{ id: "$3", panes: [77] }, true]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the clients of tmux: process, pane shown, and bracketed paste - which an older tmux leaves out", () => {
  assert.deepEqual(parseClients("4711 %3 1\n4712 %12 0\r\n4713 %4 \n\n4714  1\nno server running on /tmp/x\n"), [
    { pid: 4711, pane: "%3", bracketedPaste: true },
    { pid: 4712, pane: "%12", bracketedPaste: false },
    { pid: 4713, pane: "%4", bracketedPaste: null },
  ]);
});

test("where the panes are on a client's screen: side by side, one zoomed, floating, with a status line and titles, in a window larger than the client", () => {
  const split = "0d24,78x36,0,0{39x36,0,0,0,38x36,40,0[38x18,40,0,1,38x17,40,19,2]}";
  const text = [
    `4711 on bottom off , ${split}`,
    "4712 2 top off , c01f,78x36,0,0,2",
    `4713 off bottom top , ${split}`,
    `4714 off bottom bottom , ${split}`,
    "4715 on bottom off , d026,78x36,0,0{39x36,0,0,0,38x36,40,0,1,39x9,4,2,3}<39x9,4,2,3>\r",
    "4716 on top  10,5 c01d,200x60,0,0,0", // (an older tmux has no titles)
    "no server running on /tmp/x",
  ].join("\n");
  const boxes = (pid: number) => parseLayout(pid, text)?.map(({ left, top, width, height }) => [left, top, width, height]);
  assert.deepEqual(boxes(4711), [[0, 0, 39, 36], [40, 0, 38, 18], [40, 19, 38, 17]]);
  assert.deepEqual(boxes(4712), [[0, 2, 78, 36]]);
  assert.deepEqual(boxes(4713), [[0, 1, 39, 35], [40, 1, 38, 17], [40, 19, 38, 17]]);
  assert.deepEqual(boxes(4714), [[0, 0, 39, 35], [40, 0, 38, 18], [40, 19, 38, 16]]);
  assert.deepEqual(boxes(4715), [[0, 0, 39, 36], [40, 0, 38, 36], [4, 2, 39, 9]]);
  assert.deepEqual(boxes(4716), [[-10, -4, 200, 60]]);
  assert.equal(parseLayout(471, text), null);
});
