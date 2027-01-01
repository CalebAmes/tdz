// Launch-time hooks: what is added to a CLI's command line, and when nothing is.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { parse as parseToml } from "smol-toml";
import { CLAUDE_SETTINGS_FILE, createHookLaunch, saysLimits, writeSignalTool } from "../src/signals/inject.ts";
import type { HookLaunchInput } from "../src/signals/inject.ts";
import { tempDir } from "./helpers.ts";

function setup(t: TestContext, options: { signalTool?: string } = {}) {
  const dir = tempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  const sessionDir = join(dir, "data", "sessions", "abcdefghij");
  mkdirSync(home, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  const hookLaunch = createHookLaunch({ signalTool: options.signalTool ?? "/opt/tdz/data/bin/tdz-signal", home, env: {} });
  const input = (more: Partial<HookLaunchInput>): HookLaunchInput => ({
    cli: "claude", command: "claude", sessionId: "abcdefghij", sessionDir, token: "s3cret", serverUrl: "http://127.0.0.1:3333", enabled: true, ...more,
  });
  return { dir, home, sessionDir, hookLaunch, input };
}

/** The words a POSIX shell makes of a command line. */
const shellWords = (command: string) => execFileSync("/bin/sh", ["-c", `for a in ${command}; do printf '%s\\0' "$a"; done`], { encoding: "utf8" }).split("\0").slice(0, -1);

test("every session gets the signalling environment, hooks or not", (t) => {
  const { hookLaunch, input } = setup(t);
  const expected = { TDZ_URL: "http://127.0.0.1:3333", TDZ_SESSION_ID: "abcdefghij", TDZ_SIGNAL_TOKEN: "s3cret", TDZ_SIGNAL: "/opt/tdz/data/bin/tdz-signal" };
  assert.deepEqual(hookLaunch(input({})).env, expected);
  assert.deepEqual(hookLaunch(input({ enabled: false })).env, expected);
  assert.deepEqual(hookLaunch(input({ cli: null, command: "" })), { command: "", env: expected });
  assert.deepEqual(hookLaunch(input({ cli: null, command: "htop -d 5" })), { command: "htop -d 5", env: expected });
});

test("claude gets --settings with a hooks file in the session's folder", (t) => {
  const { sessionDir, hookLaunch, input } = setup(t);
  const file = join(sessionDir, CLAUDE_SETTINGS_FILE);
  assert.equal(hookLaunch(input({ command: "claude -r" })).command, `claude --settings ${file} -r`);
  assert.equal(hookLaunch(input({ command: "claude" })).command, `claude --settings ${file}`);
  const signal = "/opt/tdz/data/bin/tdz-signal";
  const hook = (kind: string) => [{ hooks: [{ type: "command", command: `${signal} ${kind}` }] }];
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { hooks: { Notification: hook("needs-input"), Stop: hook("turn-done"), UserPromptSubmit: hook("clear"), SessionStart: hook("session"), StopFailure: [{ matcher: "rate_limit", ...hook("limit")[0] }] } });
  assert.deepEqual([saysLimits(sessionDir), saysLimits(join(sessionDir, "nowhere"))], [true, false]);
  assert.equal(statSync(file).mode & 0o077, 0, "private to the person");
});

test("the stand-in's quoted path as first word, and paths with spaces and quotes, survive the shell", (t) => {
  const { dir, hookLaunch, input } = setup(t, { signalTool: "/Users/o'neil/my tdz/data/bin/tdz-signal" });
  const sessionDir = join(dir, "data dir", "it's", "abcdefghij");
  mkdirSync(sessionDir, { recursive: true });
  const claude = hookLaunch(input({ sessionDir, command: "'/Users/o'\\''neil/my tdz/fake-agent/bin/claude' -c" }));
  assert.deepEqual(shellWords(claude.command), ["/Users/o'neil/my tdz/fake-agent/bin/claude", "--settings", join(sessionDir, CLAUDE_SETTINGS_FILE), "-c"]);
  assert.equal(claude.env.TDZ_SIGNAL, "/Users/o'neil/my tdz/data/bin/tdz-signal", "one path, not a command line");
  // the hook command is a shell command line too
  const settings = JSON.parse(readFileSync(join(sessionDir, CLAUDE_SETTINGS_FILE), "utf8")) as { hooks: { Stop: { hooks: { command: string }[] }[] } };
  assert.deepEqual(shellWords(settings.hooks.Stop[0]!.hooks[0]!.command), ["/Users/o'neil/my tdz/data/bin/tdz-signal", "turn-done"]);

  const codex = hookLaunch(input({ cli: "codex", command: "'/Users/me/my tdz/fake-agent/bin/codex' resume --last" }));
  const words = shellWords(codex.command);
  assert.deepEqual([words[0], words[1], words[3], words[4]], ["/Users/me/my tdz/fake-agent/bin/codex", "-c", "resume", "--last"]);
  // the value is TOML, as codex reads it
  assert.deepEqual({ ...parseToml(words[2]!) }, { notify: ["/Users/o'neil/my tdz/data/bin/tdz-signal", "turn-done"] });
});

test("codex gets -c notify=[…]; opencode gets nothing", (t) => {
  const { sessionDir, hookLaunch, input } = setup(t);
  assert.equal(hookLaunch(input({ cli: "codex", command: "codex" })).command, `codex -c 'notify=["/opt/tdz/data/bin/tdz-signal","turn-done"]'`);
  assert.equal(hookLaunch(input({ cli: "opencode", command: "opencode -c" })).command, "opencode -c");
  assert.ok(!existsSync(join(sessionDir, CLAUDE_SETTINGS_FILE)), "no claude file for other CLIs");
});

test("switched off in the settings: the command is left alone and no file is written", (t) => {
  const { sessionDir, hookLaunch, input } = setup(t);
  assert.equal(hookLaunch(input({ command: "claude -r", enabled: false })).command, "claude -r");
  assert.equal(hookLaunch(input({ cli: "codex", command: "codex", enabled: false })).command, "codex");
  assert.ok(!existsSync(join(sessionDir, CLAUDE_SETTINGS_FILE)));
});

test("the person's own flags win: --settings (claude) and notify= (codex) are not overridden", (t) => {
  const { sessionDir, home, hookLaunch, input } = setup(t);
  for (const command of ["claude --settings ~/mine.json", "claude -r --settings=/x.json", `claude --settings '{"hooks":{}}'`]) {
    assert.equal(hookLaunch(input({ command })).command, command);
  }
  assert.ok(!existsSync(join(sessionDir, CLAUDE_SETTINGS_FILE)));
  assert.match(hookLaunch(input({ command: "claude --settings-preview" })).command, /^claude --settings \S+ --settings-preview$/, "only the real flag counts");
  for (const command of [`codex -c 'notify=["say","done"]'`, `codex --config notify='["x"]' resume`]) {
    assert.equal(hookLaunch(input({ cli: "codex", command })).command, command);
  }
  // codex has one notify program: the person's own, in their config.toml, is not silenced either
  mkdirSync(join(home, ".codex"));
  writeFileSync(join(home, ".codex", "config.toml"), 'model = "gpt-5"\nnotify = ["terminal-notifier", "-message", "codex"]\n');
  assert.equal(hookLaunch(input({ cli: "codex", command: "codex" })).command, "codex");
  writeFileSync(join(home, ".codex", "config.toml"), 'model = "gpt-5"\n[mcp_servers.x]\ncommand = "notify"\n');
  assert.match(hookLaunch(input({ cli: "codex", command: "codex" })).command, /^codex -c 'notify=/);
  writeFileSync(join(home, ".codex", "config.toml"), "this is [not toml");
  assert.match(hookLaunch(input({ cli: "codex", command: "codex" })).command, /^codex -c 'notify=/, "a broken config is codex's problem, not a reason to skip");
});

test("a command the shell has to interpret is not touched", (t) => {
  const { hookLaunch, input } = setup(t);
  for (const command of ['"claude" -r', "$HOME/bin/claude", "FOO=1 claude"]) {
    assert.equal(hookLaunch(input({ command })).command, command);
  }
});

test("the signal tool is one program: it runs from any shell, quoted, whatever the paths contain", (t) => {
  const { dir } = setup(t);
  const dataDir = join(dir, "my data", "it's");
  const repo = join(dir, "the repo");
  mkdirSync(join(repo, "bin"), { recursive: true });
  // a stand-in for <repo>/bin/tdz-signal that says what it was given
  writeFileSync(join(repo, "bin", "tdz-signal"), "console.log(JSON.stringify(process.argv.slice(2)));\n");
  const tool = writeSignalTool(dataDir, repo);
  assert.equal(tool, join(dataDir, "bin", "tdz-signal"));
  assert.equal(statSync(tool).mode & 0o777, 0o700);
  const shells = ["/bin/sh", "/bin/bash", "/bin/zsh"].filter((shell) => existsSync(shell));
  for (const shell of shells) {
    const out = execFileSync(shell, ["-c", '"$TDZ_SIGNAL" needs-input "waiting for   review" "$1"', "sh", '{"a":"b c"}'], { encoding: "utf8", env: { PATH: "/nonexistent", TDZ_SIGNAL: tool } });
    assert.deepEqual(JSON.parse(out), ["needs-input", "waiting for   review", '{"a":"b c"}'], shell);
  }
  // as a program without any shell (what codex does with its notify array)
  assert.deepEqual(JSON.parse(execFileSync(tool, ["turn-done", "{}"], { encoding: "utf8", env: {} })), ["turn-done", "{}"]);
  // written again at every start: the same path, with the Node of that start
  assert.equal(writeSignalTool(dataDir, repo, "/no/such/node"), tool);
  assert.match(readFileSync(tool, "utf8"), /^#!\/bin\/sh\n.*\nexec \/no\/such\/node '.*the repo\/bin\/tdz-signal' "\$@"\n$/);
});
