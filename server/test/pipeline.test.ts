// The launch pipeline (docs/launch-pipeline.md): each step's doing, and their order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApiFailure } from "../src/errors.ts";
import { cliOf, shellScript, splitFirstWord } from "../src/sessions/command.ts";
import { attachShown, plainHookLaunch, planClient, planLaunch, withProject } from "../src/sessions/pipeline.ts";
import type { HookLaunch, HookLaunchInput, LaunchRequest, LaunchSurroundings } from "../src/sessions/pipeline.ts";
import { clientFlags, readExitStatus, readFinalScreen, tmuxNameFor, tmuxTextProblem } from "../src/tmux/launch.ts";
import { tempDir } from "./helpers.ts";

const hooksOn = { claude: true, codex: true, opencode: true };
/** A tmux from before "-T": its clients get "-u" only. */
const old = { file: "/usr/bin/tmux", flags: clientFlags(false) };
/** A step 4 that shows where it ran: its arguments go right behind the program, and it remembers what it was given. */
function recordingHooks(): { hookLaunch: HookLaunch; calls: HookLaunchInput[] } {
  const calls: HookLaunchInput[] = [];
  return {
    calls,
    hookLaunch(input) {
      calls.push(input);
      const split = splitFirstWord(input.command);
      const command = input.enabled && split ? `${split.word} --hook${split.rest}` : input.command;
      return { command, env: { TDZ_URL: input.serverUrl, TDZ_SESSION_ID: input.sessionId, TDZ_SIGNAL_TOKEN: input.token, TDZ_SIGNAL: "signal-tool" } };
    },
  };
}
const request = (over: Partial<LaunchRequest> = {}): LaunchRequest => ({ id: "abcdefghij", sessionDir: "/data/sessions/abcdefghij", token: "s3cret", command: "claude -r", cwd: "/work/app", project: null, setup: "", tmux: null, ...over });
const around = (hookLaunch: HookLaunch, over: Partial<LaunchSurroundings> = {}): LaunchSurroundings => ({
  env: { SHELL: "/bin/zsh", PATH: "/usr/bin", TDZ_PORT: "3333", TMUX: "/tmp/tmux-1/default,1,0", LANG: "en_GB.UTF-8" },
  settings: { fakeAgents: true, hooks: hooksOn },
  fakeAgentBin: "/opt/tdz/fake-agent/bin",
  hookLaunch,
  serverUrl: "http://127.0.0.1:3333",
  ...over,
});

test("the steps run in order: project, stand-in, hooks, shell — each on the result of the one before", () => {
  const hooks = recordingHooks();
  const launch = planLaunch(request({ command: "claude --add-dir {project} -r", project: "/work/my app" }), around(hooks.hookLaunch));
  // the session shows the command with the project's variable and the stand-in, without TDZ's own hook arguments
  assert.deepEqual([launch.command, launch.fake, launch.cwd], ['/opt/tdz/fake-agent/bin/claude --add-dir "$TDZ_PROJECT" -r', true, "/work/app"]);
  // step 4 saw which CLI the person asked for (before the stand-in took its place) and the command after steps 2 and 3
  assert.deepEqual(hooks.calls, [{ cli: "claude", command: launch.command, sessionId: "abcdefghij", sessionDir: "/data/sessions/abcdefghij", token: "s3cret", serverUrl: "http://127.0.0.1:3333", enabled: true }]);
  // step 5 wraps what step 4 returned
  assert.deepEqual([launch.file, launch.args], ["/bin/zsh", ["-l", "-i", "-c", shellScript('/opt/tdz/fake-agent/bin/claude --hook --add-dir "$TDZ_PROJECT" -r', "/bin/zsh")]]);
  assert.match(launch.args[3]!, /\nexec "\$_tdz" --hook --add-dir "\$TDZ_PROJECT" -r\n/);
  // the environment: the server's own cleaned, the session's values, the project, what the hooks step returned
  assert.deepEqual(launch.env, {
    SHELL: "/bin/zsh", PATH: "/usr/bin", LANG: "en_GB.UTF-8", TERM: "xterm-256color", COLORTERM: "truecolor", FAKE_AGENT_NODE: process.execPath,
    TDZ_PROJECT: "/work/my app", TDZ_URL: "http://127.0.0.1:3333", TDZ_SESSION_ID: "abcdefghij", TDZ_SIGNAL_TOKEN: "s3cret", TDZ_SIGNAL: "signal-tool",
  });
});

test("hooks follow the setting of the CLI the command is; other commands and a plain shell get the signalling environment only", () => {
  const hooks = recordingHooks();
  const off = planLaunch(request({ command: "codex resume" }), around(hooks.hookLaunch, { settings: { fakeAgents: false, hooks: { ...hooksOn, codex: false } } }));
  assert.deepEqual([off.command, off.fake, hooks.calls[0]!.cli, hooks.calls[0]!.enabled], ["codex resume", false, "codex", false]);
  assert.match(off.args[3]!, /exec "\$_tdz" resume\n/);
  assert.equal(off.env.FAKE_AGENT_NODE, undefined);

  const other = planLaunch(request({ command: "cd x && claude" }), around(hooks.hookLaunch));
  assert.deepEqual([other.command, hooks.calls[1]!.cli, hooks.calls[1]!.enabled, other.args[3]], ["cd x && claude", null, false, "cd x && claude"]);
  const shell = planLaunch(request({ command: "" }), around(hooks.hookLaunch));
  assert.deepEqual([shell.command, shell.args, hooks.calls[2]!.cli, shell.env.TDZ_SIGNAL_TOKEN], ["", ["-l"], null, "s3cret"]);
  // a full path to the real program is still that CLI
  assert.deepEqual(["claude -r", "/opt/homebrew/bin/codex", "opencode", "env X=1 claude", "claudette", "", "'claude'"].map(cliOf), ["claude", "codex", "opencode", null, null, null, null]);
});

test("without a hooks step the session still gets the signalling environment; the tool to signal with is one path", () => {
  const launch = planLaunch(request(), around(plainHookLaunch("/opt/my tdz/bin/tdz-signal"), { settings: { fakeAgents: false, hooks: hooksOn } }));
  assert.equal(launch.command, "claude -r");
  assert.deepEqual(
    [launch.env.TDZ_URL, launch.env.TDZ_SESSION_ID, launch.env.TDZ_SIGNAL_TOKEN, launch.env.TDZ_SIGNAL],
    ["http://127.0.0.1:3333", "abcdefghij", "s3cret", "/opt/my tdz/bin/tdz-signal"],
  );
  assert.equal(launch.env.TDZ_PORT, undefined, "the server's own TDZ_ variables are not the session's");
});

test("{project} becomes a reference to TDZ_PROJECT, never the folder's name: quoted where it stands bare, as it is inside double quotes, refused inside single quotes", () => {
  assert.equal(withProject("claude --add-dir {project}", true), 'claude --add-dir "$TDZ_PROJECT"');
  assert.equal(withProject("cd {project} && claude {project}/docs", true), 'cd "$TDZ_PROJECT" && claude "$TDZ_PROJECT"/docs');
  assert.equal(withProject('claude --add-dir "{project}" "{project}/docs" "{project}_old"', true), 'claude --add-dir "$TDZ_PROJECT" "$TDZ_PROJECT/docs" "${TDZ_PROJECT}_old"');
  assert.equal(withProject("echo {project}x 'it''s' \\\"{project}", true), `echo "\${TDZ_PROJECT}"x 'it''s' \\"\"$TDZ_PROJECT"`);
  assert.equal(withProject("claude -r", true), "claude -r");
  assert.equal(withProject("claude -r", false), "claude -r");
  const refused = (command: string, reason: RegExp) => assert.throws(() => withProject(command, command !== "claude {project}"), (err: unknown) => err instanceof ApiFailure && err.status === 400 && reason.test(err.reason ?? ""), command);
  refused("claude {project}", /needs a project/);
  refused("echo '{project}'", /outside single quotes/);
  refused("echo 'a' \"b\" 'in {project} here'", /outside single quotes/);
});

test("a project folder named to do harm does none, wherever the person wrote {project}: its name never becomes shell text", () => {
  const dir = tempDir();
  try {
    for (const name of ["proj $(touch PWNED_DQ) x", "a;touch PWNED_SQ;b", "it's `touch PWNED_BT` \"q\" $HOME *", "new\nline", "-rf"]) {
      const project = join(dir, name);
      mkdirSync(project);
      for (const command of ["printf %s {project}", 'printf %s "{project}"', 'printf "%s" {project}']) {
        const out = execFileSync("/bin/sh", ["-c", withProject(command, true)], { encoding: "utf8", cwd: dir, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", TDZ_PROJECT: project, HOME: "/nowhere" } });
        assert.equal(out, project, `${command} with ${JSON.stringify(name)}`);
      }
    }
    assert.deepEqual(execFileSync("/bin/sh", ["-c", "ls"], { encoding: "utf8", cwd: dir }).split("\n").filter((entry) => entry.startsWith("PWNED")), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("splitFirstWord: the program and the rest, also for a quoted stand-in path", () => {
  assert.deepEqual(splitFirstWord("claude -r"), { word: "claude", rest: " -r" });
  assert.deepEqual(splitFirstWord("claude"), { word: "claude", rest: "" });
  assert.deepEqual(splitFirstWord("'/a b/fake-agent/bin/claude' -c 'x y'"), { word: "'/a b/fake-agent/bin/claude'", rest: " -c 'x y'" });
  for (const command of ["", "X=1 claude", "'relative path' x", "$(which claude)", "(claude)"]) assert.equal(splitFirstWord(command), null, command);
});

test("step 6: tmux is given fixed text, the session's made-up name and the run script's own path only; folder, environment and command are in a private script", () => {
  const dir = tempDir();
  try {
    const hooks = recordingHooks();
    const tmux = { client: { file: "/opt/homebrew/bin/tmux", flags: ["-u", "-T", "RGB"] }, name: tmuxNameFor("abcdefghij") };
    const cwd = "/work/fmt #(touch PWNED) #{session_id} it's;";
    const launch = planLaunch(request({ sessionDir: dir, command: "claude", cwd, project: "/p/app", tmux }), around(hooks.hookLaunch, { env: { SHELL: "/bin/zsh", PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-secret", "odd-name": "x", ODD_VALUE: "it's \"quoted\" $HOME\nline two" } }));
    // the client starts in the session's folder (tmux opens later windows where its first client was started), which is never an
    // argument; the one path in the command text is the run script's, inside TDZ's own data folder
    assert.deepEqual([launch.file, launch.args, launch.cwd], ["/opt/homebrew/bin/tmux", ["-u", "-T", "RGB", "new-session", "-A", "-s", "tdz-abcdefghij", `exec /bin/sh ${dir}/tmux-run.sh`], cwd]);
    assert.equal(launch.command, "/opt/tdz/fake-agent/bin/claude", "the session still shows its own command, not tmux");
    // nothing secret or session-specific on the command line or in the client's environment
    assert.ok(!JSON.stringify(launch.args).includes("s3cret") && !JSON.stringify(launch.args).includes("sk-secret"));
    assert.deepEqual(launch.env, { SHELL: "/bin/zsh", PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-secret", "odd-name": "x", ODD_VALUE: "it's \"quoted\" $HOME\nline two", TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8" });
    // the script is private and hands over everything but TERM (tmux's to set) and names a shell cannot export
    const script = join(dir, "tmux-run.sh");
    assert.equal(statSync(script).mode & 0o777, 0o600);
    const text = readFileSync(script, "utf8");
    for (const line of ["export TDZ_SESSION_ID=abcdefghij", "export TDZ_SIGNAL_TOKEN=s3cret", "export TDZ_PROJECT=/p/app", "export ANTHROPIC_API_KEY=sk-secret", "export COLORTERM=truecolor", "export FAKE_AGENT_NODE="]) assert.ok(text.includes(`\n${line}`), line);
    assert.ok(!/export TERM=|odd-name/.test(text));
    assert.ok(text.includes("\nif cd -- '/work/fmt #(touch PWNED) #{session_id} it'\\''s;'; then\n") && text.includes("\n  /bin/zsh -l -i -c '") && text.includes('exec "$_tdz" --hook\n'), text);

    // a data folder with spaces and quotes in its path: quoted for the shell tmux hands the text to
    const spaced = join(dir, "my data's $HOME", "sessions", "abcdefghij");
    mkdirSync(spaced, { recursive: true });
    const quoted = planLaunch(request({ sessionDir: spaced, command: "claude", tmux }), around(hooks.hookLaunch)).args.at(-1)!;
    assert.equal(quoted, `exec /bin/sh '${dir}/my data'\\''s $HOME/sessions/abcdefghij/tmux-run.sh'`);
    assert.equal(execFileSync("/bin/sh", ["-c", `printf %s ${quoted.slice("exec /bin/sh ".length)}`], { encoding: "utf8" }), join(spaced, "tmux-run.sh"));
    // …and one whose path tmux itself would read something into: refused in words, before anything is written
    for (const [bad, why] of [["data #(touch PWNED)", /contains "#"/], ["data;", /ending in ";"/], ["line\nbreak", /line break/]] as const) {
      const sessionDir = join(dir, bad, "sessions", "abcdefghij");
      mkdirSync(sessionDir, { recursive: true });
      assert.throws(
        () => planLaunch(request({ sessionDir, command: "claude", tmux }), around(hooks.hookLaunch)),
        (err: unknown) => err instanceof ApiFailure && err.status === 409 && why.test(err.reason ?? "") && /data folder/.test(err.reason ?? ""),
        bad,
      );
      assert.deepEqual(readdirSync(sessionDir), [], "no run script was written");
    }
    // (a ";" inside a name is not the end of anything)
    assert.equal(tmuxTextProblem("/srv/a;b/sessions/x/tmux-run.sh"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the run script, run for real: in the session's folder, with its environment intact; the exit status is left behind, a hang-up is outlived", () => {
  const dir = tempDir();
  try {
    const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", SHELL: "/bin/sh", ODD_VALUE: "it's \"quoted\" $HOME `id`\nline two" };
    const cwd = join(dir, "folder #(touch PWNED_FMT) $(touch PWNED_SUB) it's;");
    mkdirSync(cwd);
    const run = (command: string, where = cwd) => {
      planLaunch(request({ sessionDir: dir, command, cwd: where, tmux: { client: old, name: "tdz-abcdefghij" } }), around(recordingHooks().hookLaunch, { env }));
      try {
        return { status: 0, out: execFileSync("/bin/sh", ["./tmux-run.sh"], { encoding: "utf8", cwd: dir, env: { PATH: env.PATH, TERM: "screen" } }) };
      } catch (err) {
        return { status: (err as { status: number }).status, out: (err as { stdout: string }).stdout };
      }
    };
    assert.equal(readExitStatus(dir), null);
    assert.deepEqual(run('printf "%s|%s|%s|%s" "$TDZ_SESSION_ID" "$TDZ_SIGNAL_TOKEN" "$ODD_VALUE" "$PWD"; exit 7'), { status: 7, out: `abcdefghij|s3cret|${env.ODD_VALUE}|${cwd}` });
    assert.equal(readExitStatus(dir), 7);
    assert.equal(statSync(join(dir, "tmux-exit")).mode & 0o777, 0o600);
    assert.deepEqual(execFileSync("/bin/sh", ["-c", "ls -A"], { encoding: "utf8", cwd }).trim(), "", "nothing in the folder's name ran");

    // the command is hung up on (what ending the tmux session does): the script stays to say so
    assert.equal(run("kill -HUP $PPID; kill -HUP $$; sleep 5").status, 129);
    assert.equal(readExitStatus(dir), 129);
    // a folder that is gone: said in words, and the command is not run somewhere else instead
    const gone = run("touch RAN-ANYWAY; echo ran", join(dir, "no such folder"));
    assert.deepEqual([gone.status, gone.out.trim().split("\n").at(-1)], [97, `TDZ could not enter the folder ${join(dir, "no such folder")}`]);
    assert.equal(readExitStatus(dir), 97);

    // whatever the command left in the session's folder under the names the script writes — pipes nobody reads, a folder —
    // the script gets to its end, and the exit status is there
    const planted = ["tmux-exit", "tmux-screen", "tmux-screen.new", "tmux-end"];
    for (const name of planted) rmSync(join(dir, name), { recursive: true, force: true });
    const pipes = run(`cd ${dir} && mkfifo ${planted.join(" ")}; exit 4`);
    assert.deepEqual([pipes.status, readExitStatus(dir), statSync(join(dir, "tmux-exit")).isFile(), existsSync(join(dir, "tmux-end"))], [4, 4, true, false]);
    for (const name of planted) rmSync(join(dir, name), { recursive: true, force: true });
    assert.equal(run(`cd ${dir} && mkdir -p tmux-end/screen tmux-end/exit && mkfifo tmux-end/x; exit 5`).status, 5);
    assert.equal(readExitStatus(dir), 5);

    // whatever is in the session's folder under these names, reading them never waits and never trusts
    rmSync(join(dir, "tmux-exit"));
    execFileSync("mkfifo", [join(dir, "tmux-exit")]);
    assert.equal(readExitStatus(dir), null, "a pipe where the exit status should be");
    rmSync(join(dir, "tmux-screen"), { force: true });
    execFileSync("mkfifo", [join(dir, "tmux-screen")]);
    assert.equal(readFinalScreen(dir), null);
    rmSync(join(dir, "tmux-screen"));
    writeFileSync(join(dir, "tmux-screen"), "\x1b[38;2;255;100;0m╭──────────╮\x1b[0m\n│ the last answer │\n╰──────────╯\n\x1b[2mpress enter\x1b[0m   \n   \n\n");
    assert.deepEqual(readFinalScreen(dir), { data: "\x1b[38;2;255;100;0m╭──────────╮\x1b[0m\r\n│ the last answer │\r\n╰──────────╯\r\n\x1b[2mpress enter\x1b[0m   \r\n", lastLine: "press enter" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the run script keeps the pane's last screen when tmux hands it over — and does not wait for a tmux that never answers", () => {
  const dir = tempDir();
  try {
    const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", SHELL: "/bin/sh" };
    // stands in for tmux: prints a screen for capture-pane when told to, or hangs
    const tmux = join(dir, "tmux");
    writeFileSync(tmux, '#!/bin/sh\ncase "$*" in *capture-pane*) ;; *) exit 1;; esac\nif [ -e "$0.hang" ]; then sleep 60; fi\nprintf \'%s\\n\' "pane=$TMUX_PANE" "the last words"\n');
    chmodSync(tmux, 0o755);
    const run = (command: string) => {
      planLaunch(request({ sessionDir: dir, command, cwd: dir, tmux: { client: { file: tmux, flags: ["-u"] }, name: "tdz-abcdefghij" } }), around(recordingHooks().hookLaunch, { env }));
      const started = Date.now();
      try {
        execFileSync("/bin/sh", [join(dir, "tmux-run.sh")], { encoding: "utf8", cwd: "/", env: { PATH: env.PATH, TERM: "screen", TMUX_PANE: "%7" }, timeout: 20_000 });
        return { status: 0, ms: Date.now() - started };
      } catch (err) {
        return { status: (err as { status: number }).status, ms: Date.now() - started };
      }
    };
    assert.equal(run("exit 3").status, 3);
    assert.deepEqual(readFinalScreen(dir), { data: "pane=%7\r\nthe last words\r\n", lastLine: "the last words" });
    assert.deepEqual([statSync(join(dir, "tmux-screen")).mode & 0o777, readExitStatus(dir), existsSync(join(dir, "tmux-end"))], [0o600, 3, false]);

    // tmux does not answer: the script goes on without the screen after a few seconds — the one saved before stays, the status is written
    writeFileSync(tmux + ".hang", "");
    const hung = run("exit 9");
    assert.equal(hung.status, 9);
    assert.ok(hung.ms > 2000 && hung.ms < 12_000, `waited ${hung.ms} ms for tmux`);
    assert.deepEqual([readExitStatus(dir), readFinalScreen(dir)?.lastLine, existsSync(join(dir, "tmux-end"))], [9, "the last words", false]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a client on a tmux session that exists is the tmux program alone, aimed at tmux's own id for the session — never at a name", () => {
  const env = { PATH: "/usr/bin", TMUX: "/tmp/other,1,0" };
  const attach = planClient(old, "$12", attachShown("it's $HOME; rm -rf"), "/work", env);
  assert.deepEqual([attach.file, attach.args, attach.fake, attach.cwd], ["/usr/bin/tmux", ["-u", "attach-session", "-t", "$12"], false, "/work"]);
  assert.equal(attach.command, "tmux attach-session -t 'it'\\''s $HOME; rm -rf'", "what the session shows is the name, as text");
  assert.deepEqual(attach.env, { PATH: "/usr/bin", TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8" });
  // a tmux that takes "-T" is told the terminal shows 24-bit colour
  assert.deepEqual([clientFlags(true), clientFlags(false)], [["-u", "-T", "RGB"], ["-u"]]);
  // a new client for a session TDZ started keeps what the session shows
  const again = planClient({ file: "/usr/bin/tmux", flags: clientFlags(true) }, "$3", { command: "claude -r", fake: false }, "/data/sessions/abcdefghij", env);
  assert.deepEqual([again.command, again.args], ["claude -r", ["-u", "-T", "RGB", "attach-session", "-t", "$3"]]);
});
