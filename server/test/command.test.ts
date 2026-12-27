import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { ApiFailure } from "../src/errors.ts";
import { displayPath, expandHome } from "../src/paths.ts";
import { guessAgentKind, resolveCommand, sessionEnv, shellInvocation, shellQuote, shellScript, splitSimpleCommand } from "../src/sessions/command.ts";
import { resolveCwd } from "../src/sessions/cwd.ts";
import { removeTempSocket } from "../src/sessions/socket-file.ts";
import { tempDir } from "./helpers.ts";

const on = { fakeAgents: true, fakeAgentBin: "/opt/tdz/fake-agent/bin" };

test("with fake agents on, a leading claude / codex / opencode becomes the stand-in", () => {
  assert.deepEqual(resolveCommand("claude", on), { command: "/opt/tdz/fake-agent/bin/claude", fake: true });
  assert.deepEqual(resolveCommand("claude -r", on), { command: "/opt/tdz/fake-agent/bin/claude -r", fake: true });
  assert.deepEqual(resolveCommand("codex resume --last", on), { command: "/opt/tdz/fake-agent/bin/codex resume --last", fake: true });
  assert.deepEqual(resolveCommand("opencode -c", on), { command: "/opt/tdz/fake-agent/bin/opencode -c", fake: true });
  assert.deepEqual(resolveCommand("claude 'it''s' \"$HOME\"", on).command, "/opt/tdz/fake-agent/bin/claude 'it''s' \"$HOME\"");
});

test("only the exact first word is replaced, and only when the setting is on", () => {
  for (const command of ["", "claudette", "claude-code", "/usr/bin/claude", "./claude", "env X=1 claude", "X=1 claude", "echo claude", "claude;ls", "'claude'", "vim codex"]) {
    assert.deepEqual(resolveCommand(command, on), { command, fake: false }, command);
  }
  assert.deepEqual(resolveCommand("claude -r", { ...on, fakeAgents: false }), { command: "claude -r", fake: false });
});

test("a stand-in path with spaces or quotes survives the shell", () => {
  const dir = tempDir();
  try {
    const bin = join(dir, "it's my bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "claude"), '#!/bin/sh\necho "fake:$1:$2"\n', { mode: 0o755 });
    const { command, fake } = resolveCommand('claude "two words" x', { fakeAgents: true, fakeAgentBin: bin });
    assert.equal(fake, true);
    assert.equal(execFileSync("/bin/sh", ["-c", command], { encoding: "utf8" }), "fake:two words:x\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shellQuote", () => {
  assert.equal(shellQuote("/usr/local/bin/claude"), "/usr/local/bin/claude");
  assert.equal(shellQuote("a b"), "'a b'");
  assert.equal(shellQuote("it's"), "'it'\\''s'");
  assert.equal(shellQuote(""), "''");
  for (const text of ["a b", "it's", "$HOME `id` \"q\" \\ *", ""]) {
    assert.equal(execFileSync("/bin/sh", ["-c", `printf %s ${shellQuote(text)}`], { encoding: "utf8" }), text);
  }
});

test("commands run through the login shell; no command is the login shell itself", () => {
  assert.deepEqual(shellInvocation("claude -r", { SHELL: "/bin/zsh" }), { file: "/bin/zsh", args: ["-l", "-i", "-c", shellScript("claude -r", "/bin/zsh")] });
  assert.deepEqual(shellInvocation("", { SHELL: "/bin/zsh" }), { file: "/bin/zsh", args: ["-l"] });
  // no SHELL (launchd): the account's shell, then /bin/sh
  assert.deepEqual(shellInvocation("a | b", {}, "/bin/zsh"), { file: "/bin/zsh", args: ["-l", "-i", "-c", "a | b"] });
  assert.deepEqual(shellInvocation("a | b", {}, null), { file: "/bin/sh", args: ["-l", "-i", "-c", "a | b"] });
  assert.equal(shellInvocation("", { SHELL: "/bin/zsh" }, "/bin/bash").file, "/bin/zsh");
});

test("the exec wrapper is only for sh-family shells", () => {
  for (const shell of ["/bin/sh", "/bin/bash", "/bin/zsh", "/usr/bin/dash", "/opt/homebrew/bin/bash", "ksh"]) {
    assert.match(shellScript("claude -r", shell), /\nexec "\$_tdz" -r\n/, shell);
  }
  for (const shell of ["/opt/homebrew/bin/fish", "/usr/bin/nu", "/bin/tcsh", "/usr/bin/pwsh"]) {
    assert.equal(shellScript("claude -r", shell), "claude -r", shell);
    assert.deepEqual(shellInvocation("claude -r", { SHELL: shell }).args, ["-l", "-i", "-c", "claude -r"]);
  }
});

test("which commands are simple enough to replace the shell", () => {
  const simple: [string, string, string][] = [
    ["claude", "claude", ""],
    ["claude -r", "claude", " -r"],
    ["codex resume --last", "codex", " resume --last"],
    ['claude -p "a; b | c > d"', "claude", ' -p "a; b | c > d"'],
    ["claude -p 'it (really) is & so on #1'", "claude", " -p 'it (really) is & so on #1'"],
    ["claude -p a\\;b\\ c", "claude", " -p a\\;b\\ c"],
    ['claude "say \\"hi\\"; then stop"', "claude", ' "say \\"hi\\"; then stop"'],
    ["/opt/homebrew/bin/claude --model x", "/opt/homebrew/bin/claude", " --model x"],
    ["'/Users/me/my tools/fake-agent/bin/claude' -c", "'/Users/me/my tools/fake-agent/bin/claude'", " -c"],
    ["npx some-agent@latest $HOME ~/x *.md", "npx", " some-agent@latest $HOME ~/x *.md"],
  ];
  for (const [command, program, rest] of simple) assert.deepEqual(splitSimpleCommand(command), { program, rest }, command);

  const notSimple = [
    "a; b", "a && b", "a || b", "a | b", "a &", "a > out", "a < in", "a 2>&1", "(a)", "{ a; }", "a $(b)", "a `b`", 'a "$(b)"', 'a "`b`"',
    "a\nb", "a # note", "a \\", "a 'unfinished", 'a "unfinished', "FOO=bar a", "FOO=bar", "-a", '"quoted" x', "'relative path/x'", "$HOME/bin/a", "~/bin/a",
    "cd /tmp", "exec a", "eval a", "source x", ". x", "export A=1", "alias a=b", "if a", "for x", "while a", "case x", "time a", "command a", "noglob a", "echo hi", "",
  ];
  for (const command of notSimple) {
    assert.equal(splitSimpleCommand(command), null, command);
    assert.equal(shellScript(command, "/bin/sh"), command, command);
  }
});

// What the shells really do with the script, in each shell there is on this machine.
const rc = 'alias greet="echo aliased"\nlazy() { echo "function $1"; }\n';
const shells: { name: string; run: (rcFile: string, script: string) => { file: string; args: string[]; env?: Record<string, string> } }[] = [
  { name: "sh", run: (rcFile, script) => ({ file: "/bin/sh", args: ["-i", "-c", script], env: { ENV: rcFile } }) },
  { name: "bash", run: (rcFile, script) => ({ file: "bash", args: ["--rcfile", rcFile, "-i", "-c", script] }) },
  { name: "zsh", run: (rcFile, script) => ({ file: "zsh", args: ["-i", "-c", script], env: { ZDOTDIR: dirname(rcFile) } }) },
];
const installed = (shell: string) => spawnSync("/bin/sh", ["-c", `command -v ${shell}`]).status === 0;

for (const shell of shells) {
  test(`a simple command replaces the shell, everything else still works (${shell.name})`, { skip: !installed(shell.name) && `${shell.name} is not installed` }, () => {
    const dir = tempDir();
    try {
      const rcFile = join(dir, ".zshrc"); // the name zsh looks for; the others are pointed at it
      writeFileSync(rcFile, rc);
      const run = (command: string) => {
        const { file, args, env } = shell.run(rcFile, shellScript(command, shell.name));
        const result = spawnSync(file, args, { encoding: "utf8", env: { ...process.env, ...env }, cwd: dir });
        return { out: result.stdout.trim(), status: result.status };
      };
      // exec'ed: the program's parent is this test, not a shell in between; its exit code is the result
      assert.deepEqual(run("sh -c 'echo $PPID; exit 7'"), { out: String(process.pid), status: 7 });
      assert.deepEqual(run("'/bin/sh' -c 'echo \"$1\"' x 'two words'"), { out: "two words", status: 0 });
      // not programs on PATH: an alias and a function run as typed
      assert.deepEqual(run("greet"), { out: "aliased", status: 0 });
      assert.deepEqual(run("lazy loader"), { out: "function loader", status: 0 });
      // not simple: untouched
      assert.deepEqual(run("echo one; echo two"), { out: "one\ntwo", status: 0 });
      // unknown command: the shell's own "not found", not a broken script
      assert.equal(run("no-such-program-tdz --x").status, 127);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("the agent kind of an unlabelled command", () => {
  assert.equal(guessAgentKind(""), "shell");
  assert.equal(guessAgentKind("claude -r"), "claude");
  assert.equal(guessAgentKind("/opt/bin/codex exec x"), "codex");
  assert.equal(guessAgentKind("htop"), "custom");
});

test("session environment: terminal type, session id, a locale, and none of the server's leftovers", () => {
  const env = sessionEnv("abc", {
    PATH: "/bin", HOME: "/home/x", NODE_OPTIONS: "--watch", WATCH_REPORT_DEPENDENCIES: "1", npm_config_x: "1", npm_lifecycle_event: "dev", TDZ_PORT: "3333",
    COLUMNS: "80", TERM: "dumb", PWD: "/srv", FAKE_AGENT_SPEED: "0", TERM_PROGRAM: "iTerm.app", LC_TERMINAL: "iTerm2", ITERM_SESSION_ID: "w0t0p0",
    KITTY_WINDOW_ID: "1", WEZTERM_PANE: "0", ALACRITTY_LOG: "/x", VTE_VERSION: "7006", WT_SESSION: "x", KONSOLE_VERSION: "1", GNOME_TERMINAL_SERVICE: ":1",
  });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/home/x", FAKE_AGENT_SPEED: "0", TERM: "xterm-256color", COLORTERM: "truecolor", TDZ_SESSION_ID: "abc", LANG: "en_US.UTF-8" });
  assert.equal(sessionEnv("abc", { LANG: "de_DE.UTF-8" }).LANG, "de_DE.UTF-8");
  assert.equal(sessionEnv("abc", { LC_ALL: "C.UTF-8" }).LANG, undefined);
  // sessions running a stand-in agent are told which Node to use
  assert.equal(sessionEnv("abc", {}).FAKE_AGENT_NODE, undefined);
  assert.equal(sessionEnv("abc", { FAKE_AGENT_NODE: "/old/node" }, true).FAKE_AGENT_NODE, process.execPath);
});

test("cwd: ~ is expanded, the folder must exist, the real path is stored", () => {
  const dir = tempDir();
  try {
    mkdirSync(join(dir, "real folder"));
    symlinkSync(join(dir, "real folder"), join(dir, "link"));
    writeFileSync(join(dir, "file.txt"), "");
    assert.equal(resolveCwd("~"), homedir());
    assert.equal(resolveCwd(join(dir, "real folder") + "/"), join(dir, "real folder"));
    assert.equal(resolveCwd(join(dir, "link")), join(dir, "real folder"));
    assert.equal(resolveCwd(join(dir, "real folder", "..", "link", ".")), join(dir, "real folder"));
    for (const bad of [undefined, 7, "", "  ", "relative/path", "~someone", join(dir, "missing"), join(dir, "file.txt")]) {
      assert.throws(() => resolveCwd(bad), (err) => err instanceof ApiFailure && err.status === 400, String(bad));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stale socket in the temp dir is removed; nothing else ever is", async () => {
  const dir = tempDir();
  const name = `tdz-${randomBytes(8).toString("hex")}.sock`;
  const inTemp = join(tmpdir(), name);
  const elsewhere = join(dir, name);
  const wrongName = join(tmpdir(), `other-${randomBytes(8).toString("hex")}.sock`);
  const plainFile = join(tmpdir(), `tdz-${randomBytes(8).toString("hex")}.sock`);
  const servers = await Promise.all([inTemp, elsewhere, wrongName].map((path) => new Promise<Server>((resolve) => {
    const server = createServer();
    server.listen(path, () => resolve(server));
  })));
  writeFileSync(plainFile, "not a socket");
  try {
    assert.equal(removeTempSocket(elsewhere), false);
    assert.equal(removeTempSocket(wrongName), false);
    assert.equal(removeTempSocket(plainFile), false);
    assert.equal(removeTempSocket(join(tmpdir(), "..", basename(dir), name)), false);
    assert.ok(existsSync(elsewhere) && existsSync(wrongName) && existsSync(plainFile));
    assert.equal(removeTempSocket(inTemp), true);
    assert.equal(existsSync(inTemp), false);
    assert.equal(removeTempSocket(inTemp), false);
  } finally {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
    for (const path of [inTemp, wrongName, plainFile]) rmSync(path, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("home paths", () => {
  assert.equal(expandHome("~", "/Users/me"), "/Users/me");
  assert.equal(expandHome("~/a/b", "/Users/me"), "/Users/me/a/b");
  assert.equal(expandHome("/x/~", "/Users/me"), "/x/~");
  assert.equal(displayPath("/Users/me", "/Users/me"), "~");
  assert.equal(displayPath("/Users/me/a", "/Users/me"), "~/a");
  assert.equal(displayPath("/Users/meow/a", "/Users/me"), "/Users/meow/a");
});

test("config: data directory and fake agents can come from the environment", () => {
  const plain = loadConfig({});
  assert.equal(plain.dataDir, join(plain.root, "data"));
  assert.equal(plain.fakeAgentBin, join(plain.root, "fake-agent", "bin"));
  const custom = loadConfig({ TDZ_DATA_DIR: "/tmp/elsewhere", TDZ_FAKE_AGENTS: "1" });
  assert.equal(custom.dataDir, "/tmp/elsewhere");
  assert.equal(custom.fakeAgents, true);
  assert.equal(loadConfig({ TDZ_FAKE_AGENTS: "0" }).fakeAgents, false);
  assert.equal(plain.maxSessions, 32);
  assert.equal(loadConfig({ TDZ_MAX_SESSIONS: "4" }).maxSessions, 4);
  assert.throws(() => loadConfig({ TDZ_MAX_SESSIONS: "many" }), /maxSessions/);
});
