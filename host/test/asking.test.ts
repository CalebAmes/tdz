// HostState.asking: "the bottom of the screen shows an agent's question". The wordings live in
// shared/asking.ts (the browser's compose bar uses the same list); the host reports what it sees at
// its once-a-second look at the screen. Checked here on recorded screens and on the stand-in
// agents' real dialogs.

import assert from "node:assert/strict";
import { test } from "node:test";
import { agentIsAsking } from "../../shared/asking.ts";
import * as screens from "../../shared/asking.fixtures.ts";
import { readState } from "../src/client.ts";
import { Screen } from "../src/screen.ts";
import { Sandbox, waitFor } from "../test-support/harness.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

test("the stand-ins asking for permission are seen", () => {
  assert.equal(agentIsAsking(screens.claudeAsking), true, "claude: Do you want to proceed?");
  assert.equal(agentIsAsking(screens.codexAsking), true, "codex: run a command");
  assert.equal(agentIsAsking(screens.codexAskingEdits), true, "codex: make edits");
  assert.equal(agentIsAsking(screens.opencodeAsking), true, "opencode: Permission required");
  assert.equal(agentIsAsking(screens.shellAsking), true, 'read -p "Continue? (y/n) "');
});

test("the real claude's choices are seen: a question it asks, and whether to trust a folder", () => {
  // Claude Code 2.1.355, read off the terminal
  const question = ["Which color do you like?", "", "❯ 1. Red", "  2. Green", "  3. Blue", "", "↑/↓ to navigate · enter to select · esc to cancel"];
  assert.equal(agentIsAsking({ rows: question, cursorRow: 2 }), true);
  const trust = ["Trust this folder?", "", "❱ No, exit", "  Yes, I trust this folder", "", "enter to confirm · esc to cancel"];
  assert.equal(agentIsAsking({ rows: trust, cursorRow: 2 }), true);
  // Before it opens a conversation again (the wordings are in the program's text; the screens are put together from them)
  const again = [["Resume this conversation?", "", "❯ Yes, resume", "  No, exit"], ["This session is 5h 2m old and 130k tokens.", "", "❯ 1. Resume from summary (recommended)", "  2. Resume full session as-is"], ["This session belongs to another account", "❯ Exit"]];
  for (const rows of again) assert.equal(agentIsAsking({ rows, cursorRow: 2 }), true, rows[0]);
  assert.equal(agentIsAsking({ rows: ["⏺ It can resume from summary, or you run claude again.", "❯ "], cursorRow: 1 }), false);
  // …and its idle prompt and its working line are not
  for (const footer of ["⏵⏵ auto mode on (shift+tab to cycle) · ← 2 agents", "⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt"]) assert.equal(agentIsAsking({ rows: ["❯ ", footer], cursorRow: 0 }), false, footer);
});

test("idle, answered and declined screens, and a shell, are not questions", () => {
  for (const name of ["claudeIdle", "claudeDeclined", "codexIdle", "opencodeIdle", "opencodeAnswered", "shellAnswered"] as const) {
    assert.equal(agentIsAsking(screens[name]), false, name);
  }
});

test("the agents' echo of a numbered-list prompt is not a choice list", () => {
  assert.equal(agentIsAsking(screens.claudeNumberedEcho), false, "claude: > 1. … 2. …");
  assert.equal(agentIsAsking(screens.codexNumberedEcho), false, "codex: › 1. … 2. …");
});

test("lists in an answer are not questions", () => {
  const rows = ["⏺ Here is the plan:", "", "  1. First, read the config", "  2. Then fix the parser", "", "╭────╮", "│ >  │", "╰────╯"];
  assert.equal(agentIsAsking({ rows, cursorRow: 6 }), false);
  const markdown = ["⏺ Options:", "  - keep it", "  - drop it", "", "› Ask Codex to do anything"];
  assert.equal(agentIsAsking({ rows: markdown, cursorRow: 4 }), false);
});

test("a question more than 12 rows above the bottom is over", () => {
  const rows = ['⏺ I asked "Do you want to proceed?" earlier', ...Array.from({ length: 14 }, (_, i) => "output line " + i), "> "];
  assert.equal(agentIsAsking({ rows, cursorRow: rows.length - 1 }), false);
  const recent = ["Do you want to proceed?", ...Array.from({ length: 10 }, (_, i) => "option " + i), "> "];
  assert.equal(agentIsAsking({ rows: recent, cursorRow: recent.length - 1 }), true, "still within the last 12 rows");
});

test("(y/n) counts only where a line ends with it", () => {
  assert.equal(agentIsAsking({ rows: ["Overwrite existing file? (y/N) "], cursorRow: 0 }), true);
  assert.equal(agentIsAsking({ rows: ["Continue [Y/n]:"], cursorRow: 0 }), true);
  assert.equal(agentIsAsking({ rows: ["use (y/n) prompts sparingly, said the docs"], cursorRow: 0 }), false);
});

test("wordings of the three CLIs", () => {
  for (const line of ["Do you want to make this edit to app.ts?", "Do you want to create notes.md?", "Would you like to apply the patch?", "Allow command?", "  Allow once   Allow always   Reject"]) {
    assert.equal(agentIsAsking({ rows: [line], cursorRow: 0 }), true, line);
  }
});

test("inside a wrapper (tmux): its status rows are never a question, and the window is measured in the command's rows", async () => {
  const put = (screen: Screen, text: string) => new Promise<void>((resolve) => {
    screen.write(new TextEncoder().encode(text));
    screen.whenParsed(resolve);
  });
  const row = (n: number, text: string) => `\x1b[${n};1H\x1b[2K${text}`;
  const screen = new Screen(60, 20, () => {}, { top: 1, bottom: 1 });
  await put(screen, row(1, "Allow command? [y/n]") + row(20, "[tdz-abc] 0:claude* (y/n)") + row(10, "> "));
  assert.equal(screen.asking(), false, "status rows above and below");
  await put(screen, row(3, "Do you want to proceed?") + row(19, "> "));
  assert.equal(screen.asking(), false, "the cursor is 16 rows further down: that question is over");
  await put(screen, row(12, "Do you want to proceed?") + row(13, "❯ 1. Yes") + row(14, "  2. No"));
  assert.equal(screen.asking(), true);
  screen.dispose();
});

// What each stand-in takes as "yes" at its permission dialog.
const YES = { claude: "1", codex: "y", opencode: "y" } as const;

test("the host reports asking while a stand-in's permission dialog is up, and not before or after", async (t) => {
  const sandbox = new Sandbox(t);
  const flavours = ["claude", "codex", "opencode"] as const;
  const watched = await Promise.all(flavours.map(async (flavour) => {
    const session = await sandbox.agent(flavour, flavour);
    const connection = await sandbox.connect(session);
    const reported: boolean[] = [];
    connection.onState((state) => {
      if (state.asking !== undefined && state.asking !== reported.at(-1)) reported.push(state.asking);
    });
    return { flavour, session, connection, reported };
  }));

  // Idle at the input box: the host has looked at least once and saw no question.
  await waitFor("the agents to draw themselves", () => watched.every(({ connection }) => connection.state.lastLine !== ""));
  await sleep(1500);
  for (const { flavour, connection } of watched) assert.equal(connection.state.asking, false, `${flavour} idle`);

  // A numbered list typed into the input box (not sent) is not a question either.
  for (const { connection } of watched) connection.input("1. first 2. second");
  await sleep(1500);
  for (const { flavour, connection } of watched) assert.equal(connection.state.asking, false, `${flavour} with a numbered list typed`);

  for (const { connection } of watched) connection.input(" danger\r");
  await waitFor("asking to be reported by all three", () => watched.every(({ connection }) => connection.state.asking === true), 20_000);
  for (const { flavour, session } of watched) {
    // state.json follows within its own interval; the live state is what the server uses.
    assert.equal(readState(session.dir)?.status, "running", flavour);
  }

  for (const { flavour, connection } of watched) connection.input(YES[flavour]);
  await waitFor("asking to end after the answer", () => watched.every(({ connection }) => connection.state.asking === false), 20_000);
  await sleep(1500);
  for (const { flavour, connection, reported } of watched) {
    assert.equal(connection.state.asking, false, `${flavour} after answering`);
    assert.deepEqual(reported, [false, true, false], `${flavour}: one question, reported once`);
  }
});

test("a host says nothing about asking before it has looked at its screen", async (t) => {
  const sandbox = new Sandbox(t);
  const silent = await sandbox.sh("silent", "sleep 30");
  assert.equal(silent.state.asking, undefined, "just started: no word yet");
  const connection = await sandbox.connect(silent);
  await sleep(1500);
  assert.equal(connection.state.asking, undefined, "nothing printed, nothing looked at");
  const talking = await sandbox.sh("talking", "sleep 0.3; echo hello; sleep 30");
  const second = await sandbox.connect(talking);
  await waitFor("its first look", () => second.state.asking !== undefined);
  assert.equal(second.state.asking, false);
});

test("a command that ends with a question on its last screen is not asking", async (t) => {
  const sandbox = new Sandbox(t);
  const session = await sandbox.sh("ended", "printf 'Continue? (y/n) '; sleep 2.5; exit 0");
  const connection = await sandbox.connect(session);
  await waitFor("the prompt to be seen", () => connection.state.asking === true);
  await waitFor("the exit", () => connection.state.status === "exited");
  assert.equal(connection.state.asking, false);
  assert.equal(readState(session.dir)?.asking, false);
});
