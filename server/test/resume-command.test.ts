import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { resumeCommand } from "../src/sessions/resume-command.ts";

const ID = "0b9d1f3e-1111-4222-8333-444455556666";
const to = (command: string, id: string | null = ID) => resumeCommand(command, id).command;

test("the conversation's id takes the place of what the command said about which conversation to open", () => {
  for (const [from, rest] of [
    ["claude", ""],
    ["claude -c", ""],
    ["claude --continue --model opus", " --model opus"],
    ["claude -r", ""],
    ["claude --resume old-name --verbose", " --verbose"],
    ["claude --resume=old --verbose", " --verbose"],
    ["claude -r --verbose", " --verbose"],
    ["claude --session-id 11111111-1111-4111-8111-111111111111 --fork-session", ""],
  ] as const) assert.equal(to(from), `claude --resume ${ID}${rest}`, from);
  assert.equal(to("/opt/bin/claude -c"), `/opt/bin/claude --resume ${ID}`);
});

test("other flags stay as written, and a first prompt goes", () => {
  for (const [from, rest] of [
    ["claude 'fix the \"build\"'", ""],
    ["claude --model opus fix the build", " --model opus"],
    ["claude --dangerously-skip-permissions 'go on'", " --dangerously-skip-permissions"],
    [`claude --append-system-prompt "it's \\"fine\\"" -- --resume`, ` --append-system-prompt "it's \\"fine\\""`],
    ["claude --add-dir ../a '../b c' --model=opus hello", " --add-dir ../a '../b c' --model=opus"],
    ["claude --allowedTools 'Bash(git *)' Edit -n my\\ name", " --allowedTools 'Bash(git *)' Edit -n my\\ name"],
    [`claude --add-dir "$TDZ_PROJECT"`, ` --add-dir "$TDZ_PROJECT"`],
    ["claude --new-flag --verbose", " --new-flag --verbose"],
    ["claude --new-flag=3 hello", " --new-flag=3"],
  ] as const) assert.equal(to(from), `claude --resume ${ID}${rest}`, from);
});

test("with nothing said there is nothing to resume", () => {
  assert.equal(to("claude -c --model opus hello", null), "claude --model opus");
});

test("a command that cannot be rewritten for certain is refused, with the reason", () => {
  for (const command of [
    "cd x && claude", "claude | tee log", "env A=1 claude", "codex", "", "claude $(cat prompt)", "claude $FLAGS", "claude *.md",
    "claude -p hello", "claude --print", "claude --worktree x", "claude --bg", "claude mcp list", "claude --new-flag maybe", "claude -cr", "claude --no-session-persistence",
  ]) {
    const { command: made, problem } = resumeCommand(command, ID);
    assert.equal(made, null, command);
    assert.ok(problem, command);
  }
});

test("an id that is not one of Claude's never reaches a command line", () => {
  for (const id of ["", "x", "; rm -rf ~", `${ID}; true`, `${ID}\n`, `--${ID}`, `$(true)${ID.slice(7)}`, "last"]) assert.equal(to("claude", id), null, id);
});

test("a shell reads the kept words as it read them before", () => {
  const command = `claude --add-dir 'a b' "c\\"d" e\\ f --model "x y" 'the prompt'`;
  const read = (line: string) => execFileSync("/bin/sh", ["-c", `claude() { printf '%s\\n' "$@"; }; ${line}`], { encoding: "utf8" }).split("\n").slice(0, -1);
  assert.deepEqual(read(to(command)!), ["--resume", ID, ...read(command).slice(0, -1)]);
});
