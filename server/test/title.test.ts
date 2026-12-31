// Which terminal titles are kept, and what is left of them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { STEADY_TITLE_MAX, steadyTitle } from "../../shared/titles.ts";
import { TITLE_MAX, atPrompt, titleFor } from "../src/sessions/title.ts";
import type { TitledSession } from "../src/sessions/title.ts";

const machine = { host: "kai-mac.local", user: "kai", home: "/home/kai" };
const agent: TitledSession = { agent: "claude", originalCommand: "claude -r", cwd: "/home/kai/code/neon-market", folder: null, project: null, agentName: null, tmux: null, madeName: "claude · neon-market", title: null };
const shell: TitledSession = { ...agent, agent: "shell", originalCommand: "", madeName: "shell · neon-market" };
const window: TitledSession = { ...agent, agent: "custom", originalCommand: "", madeName: "tmux · work", tmux: { name: "work", role: "attach" } };
const kept = (raw: string, session = agent) => titleFor(steadyTitle(raw), session, machine);

test("a mark that moves is not a change; what an agent's mark says about who wrote the title is kept", () => {
  for (const mark of ["✳", "⠂", "⠐", "⠋", "✶", "✻", "[ ! ]", "[ . ]", "· ✳\ufe0f"]) assert.equal(steadyTitle(`${mark} Fix the login`), "✳ Fix the login", mark);
  for (const mark of ["●", "🔔", "*", "|", "/", "-", "\\"]) assert.equal(steadyTitle(`${mark} Fix the login`), "Fix the login", mark);
  assert.equal(steadyTitle("  Fix\tthe\r\nlogin\u2028now  "), "Fix the login now");
  for (const nothing of ["", " ", "✳", "⠂ ", "* *"]) assert.equal(steadyTitle(nothing), "", nothing);
  assert.equal(steadyTitle("*really* fix it"), "*really* fix it");
  assert.equal(steadyTitle("✳ " + "😀x".repeat(1_000_000)).length < 2 * STEADY_TITLE_MAX, true);
});

test("what the agents set: the part that says what it is about, or nothing", () => {
  assert.equal(kept("✳ Fix the login"), "Fix the login");
  assert.equal(kept("Fix the login"), "Fix the login", "an agent need not have a mark");
  assert.equal(kept("✳ Claude Code"), null);
  const codex = { ...agent, agent: "codex" as const, originalCommand: "codex", madeName: "codex · neon-market" };
  for (const text of ["⠋ neon-market", "neon-market", "[ ! ] Action Required | neon-market", "Working | neon-market", "⠋ neon-mar...", "0199a3c2-7d1e-7f00-8a51-3c2b1a0f9e8d | neon-market"]) assert.equal(kept(text, codex), null, text);
  for (const text of ["⠋ neon-market | Fix the login", "[ . ] Action Required | neon-market | Fix the login", "Fix the login | Ready"]) assert.equal(kept(text, codex), "Fix the login", text);
  const opencode = { ...agent, agent: "opencode" as const, originalCommand: "opencode", madeName: "opencode · neon-market" };
  assert.deepEqual([kept("OpenCode", opencode), kept("OC | Fix the login", opencode), kept("OC | Fix the login", window)], [null, "Fix the login", "Fix the login"]);
});

test("what only repeats the machine, the person, the folder or the program is no title", () => {
  const session = { ...agent, project: "/srv/Ramen API", agentName: "neon" };
  for (const text of [
    "kai-mac.local", "kai-mac", "KAI-MAC", "other-mac.local", "kai", "kai@kai-mac", "kai@box: ~/code", "kai@box:~", "kai@box ~/code", "~", "~/code/neon-market", "/home/kai/My Folder", "…/code/neon-market", "./x",
    "neon-market", "Ramen API", "neon", "claude", "claude -r", "zsh", "-zsh", "2.1.355", "claude · neon-market", "zsh - ~/code", "neon-market — claude", "claude: neon-market", "...", "\u202e\u200b",
  ]) assert.equal(kept(text, session), null, JSON.stringify(text));
  for (const text of ["neon-market prices are wrong", "Review a/b tests", "Why does kai@box refuse ssh?", "fix: /login redirects", "日本語のタイトル"]) assert.equal(kept(text, session), text);
});

test("in a plain shell, and in a tmux session TDZ only looks into, a title needs an agent's mark", () => {
  for (const session of [shell, window, { ...agent, agent: "custom" as const, originalCommand: "bash -l" }]) {
    for (const text of ["vim notes.md", "npm run dev", "kai@kai-mac: ~", "neon-market"]) assert.equal(kept(text, session), null, text);
    assert.equal(kept("⠂ Fix the login", session), "Fix the login");
    // a mark that is only there while the agent works
    assert.equal(kept("Fix the login", { ...session, title: "Fix the login" }), "Fix the login");
    assert.equal(kept("", { ...session, title: "Fix the login" }), null, "the program is gone, the shell is there again");
  }
  assert.equal(kept("", { ...agent, title: "Fix the login" }), "Fix the login", "an agent that quits");
});

test("a shell at its prompt: in a plain shell and an attached session; elsewhere tmux names the script that runs the command", () => {
  for (const session of [shell, window]) assert.deepEqual(["zsh", "-zsh", "bash", "claude", "2.1.355", ""].map((command) => atPrompt(session, command)), [true, true, true, false, false, false]);
  assert.equal(atPrompt({ ...agent, tmux: { name: "tdz-x", role: "launch" } }, "bash"), false);
});

test("hostile titles: one clean line of bounded length", () => {
  assert.equal(kept("✳ \u202egnp.\u2066exe\u200b\u0007 now"), "gnp.exe now");
  assert.equal(kept("✳ <b>x</b> #{pane_id} $(id)"), "<b>x</b> #{pane_id} $(id)");
  const long = kept("✳ " + "word ".repeat(100))!;
  assert.ok(Array.from(long).length <= TITLE_MAX && long.endsWith("word…"), long);
  assert.doesNotMatch(kept("✳ x " + "😀".repeat(300))!, /\p{Surrogate}/u, "no character is cut in half");
  assert.equal(kept("✳ Z" + "\u0301".repeat(50) + "algo"), "Z\u0301\u0301algo");
});
