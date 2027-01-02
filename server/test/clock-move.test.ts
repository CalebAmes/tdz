// The clock at a limit with "Switch to another account" on: where a session goes, when it does not, what is said there and when
// nothing is. Against the stand-in for the manager in clock-setup.ts; the real thing is in clock-move-e2e.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { UsageReading } from "../../shared/api.ts";
import { readStand } from "../src/clock/prompt.ts";
import type { Stand } from "../src/clock/prompt.ts";
import { chooseAccount, roomAt } from "../src/clock/room.ts";
import { Agent, DUE, HOUR, MENU, MINUTE, OWN_WAIT, RESET, SECOND, SESSION_LIMIT, START, WEEKLY_LIMIT, at, reasonOf, setup } from "./clock-setup.ts";
import { until } from "./helpers.ts";

type Setup = ReturnType<typeof setup>;
type Options = Parameters<typeof setup>[1];
const BOX = ["─".repeat(60), "❯ ", "─".repeat(60)];
const QUESTION = ["Resume this conversation?", "", "❯ 1. Resume from summary", "  2. Resume full session as-is", "", "Enter to confirm · Esc to resume"];

/** Two accounts, the other one with room, both settings on unless said otherwise. */
function two(t: TestContext, options: Options = {}): Setup {
  const s = setup(t, { move: true, ...options });
  s.usage.others.other = [s.limit("Session", 20, at(4 * HOUR)), s.limit("Week, all models", 30, at(90 * HOUR))];
  return s;
}
const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
/** It stops, and what follows at once has happened. */
async function stop(s: Setup, id = "a", message = SESSION_LIMIT) {
  await s.stop(id, message);
  await s.server.clock.check();
}
/** It stops, and is open in the other account, with an empty box. */
async function moved(s: Setup, id = "a") {
  const agent = s.agents.get(id)!;
  await stop(s, id);
  assert.equal(s.sessions.get(id)?.switching?.phase, "switching");
  s.opened(id);
  await s.server.clock.check();
  return agent;
}
/** Every few seconds for so long. */
async function pass(s: Setup, from: number, ms: number, step = 5 * SECOND) {
  for (let time = from; time <= from + ms; time += step) await s.goTo(time);
}

test("it stops on its session limit: it goes to the account with room, and on there, with one message", async (t) => {
  const s = two(t);
  const agent = s.add("a");
  await stop(s);
  assert.deepEqual([s.world.switches, agent.input], [[["a", "other"]], ""]);
  assert.equal(s.usage.accounts.at(-1), "other");
  s.opened();
  assert.deepEqual([s.now()?.state, s.now()?.message, s.now()?.limit], ["set", "continue working", null]);
  await s.server.clock.check();
  assert.deepEqual([agent.sent, s.now()], [["continue working"], null]);
  assert.deepEqual(s.sessions.get("a")?.moved, { from: "claude", to: "other", at: at(0) });
  await pass(s, 0, 6 * HOUR, MINUTE);
  assert.deepEqual([agent.sent.length, s.world.switches.length, agent.entered], [1, 1, 0], "nothing at the old account's reset, and it does not go back");
});

test("the weekly limit for all models counts as well, one of a single model does not", async (t) => {
  const s = two(t);
  s.add("a");
  s.add("b");
  s.usage.limits = [s.limit("Session", 30, RESET), s.limit("Week, all models", 100, at(70 * HOUR)), s.limit("Week, Opus", 100, at(60 * HOUR))];
  await stop(s, "a", WEEKLY_LIMIT);
  assert.equal(s.world.switches.length, 1);
  s.opened();
  s.usage.limits = [s.limit("Session", 30, RESET), s.limit("Week, all models", 40, at(70 * HOUR)), s.limit("Week, Opus", 100, at(60 * HOUR))];
  await stop(s, "b", "You've hit your Opus limit · resets Mon 12:00am");
  assert.deepEqual([s.world.switches.length, s.now("b")?.state], [1, "limit"]);
});

test("all four combinations of the two settings, with room elsewhere and without", async (t) => {
  for (const [auto, move, room, switches, sentLater] of [
    [true, true, true, 1, 0], [true, true, false, 0, 1], [false, true, true, 1, 0], [false, true, false, 0, 0],
    [true, false, true, 0, 1], [true, false, false, 0, 1], [false, false, true, 0, 0], [false, false, false, 0, 0],
  ] as const) {
    const s = two(t, { auto, move });
    if (!room) s.usage.others.other = [s.limit("Session", 96, at(4 * HOUR))];
    const agent = s.add("a");
    await stop(s);
    assert.equal(s.world.switches.length, switches, `${auto} ${move} ${room}`);
    if (switches) continue;
    assert.equal(s.now()?.state, auto ? "set" : "limit");
    s.usage.limits = [];
    await pass(s, DUE, MINUTE);
    assert.equal(agent.sent.length, sentLater, `${auto} ${move} ${room}`);
  }
});

test("a session's own choice counts more than the setting, each of the two by itself", async (t) => {
  const s = two(t, { auto: false, move: false });
  s.add("a", { atLimit: { autoSwitch: true, autoContinue: null } });
  s.add("b", { atLimit: { autoSwitch: null, autoContinue: true } });
  s.add("c");
  for (const id of ["a", "b", "c"]) await stop(s, id);
  assert.deepEqual([s.world.switches, s.now("b")?.state, s.now("c")?.state], [[["a", "other"]], "set", "limit"]);

  const on = two(t);
  on.add("a", { atLimit: { autoSwitch: false, autoContinue: null } });
  on.add("b", { atLimit: { autoSwitch: false, autoContinue: false } });
  for (const id of ["a", "b"]) await stop(on, id);
  assert.deepEqual([on.world.switches, on.now("a")?.state, on.now("b")?.state], [[], "set", "limit"]);
});

test("a choice made while it stands at a limit counts at once, for that session alone; a changed setting for those that follow it", async (t) => {
  const s = two(t, { auto: false, move: false });
  for (const id of ["a", "b", "c"]) s.add(id);
  s.change("c", { atLimit: { autoSwitch: false, autoContinue: false } });
  for (const id of ["a", "b", "c"]) await stop(s, id);
  const states = () => ["a", "b", "c"].map((id) => s.now(id)?.state);
  s.choose("a", { autoContinue: true });
  assert.deepEqual(states(), ["set", "limit", "limit"]);
  s.settings.update({ autoContinue: true });
  assert.deepEqual(states(), ["set", "set", "limit"]);
  s.choose("a", { autoContinue: false });
  s.settings.update({ autoContinue: false });
  assert.deepEqual(states(), ["limit", "limit", "limit"]);
  await s.server.clock.set("b", { at: at(3 * HOUR) });
  s.choose("b", { autoContinue: true });
  s.choose("b", { autoContinue: false });
  assert.deepEqual([s.now("b")?.state, s.now("b")?.auto], ["set", false], "one set by hand stays");
  s.choose("a", { autoSwitch: true });
  await s.server.clock.check();
  assert.deepEqual(s.world.switches, [["a", "other"]]);
});

// ---- which account -----------------------------------------------------------------------------------------

const account = (id: string, ...limits: [number | null, number | null][]) => ({ id, reading: { at: at(0), plan: null, credits: null, limits: limits.map(([percent, reset], i) => ({ name: `${i}`, percent, resetsAt: reset === null ? null : at(reset), severity: null, active: false })) } satisfies UsageReading });

test("the account with the most room by its fullest limit; one that cannot be told is none", () => {
  assert.equal(chooseAccount([account("a", [90, HOUR], [10, HOUR]), account("b", [50, HOUR], [60, HOUR]), account("c", [0, null], [94, HOUR])]), "b");
  assert.equal(chooseAccount([account("a", [95, HOUR]), { id: "b", reading: null }, account("c"), account("d", [10, HOUR], [null, null])]), null);
  assert.equal(chooseAccount([account("a", [94.9, HOUR])]), "a");
  assert.equal(chooseAccount([]), null);
});

test("when one will have room: after the last of its limits in the way, and the first account of all", () => {
  const time = (ms: number) => START + ms;
  assert.equal(roomAt([account("a", [100, 3 * HOUR], [96, 9 * HOUR], [20, 1]), account("b", [100, 5 * HOUR])]), time(5 * HOUR));
  assert.equal(roomAt([account("a", [100, null]), { id: "b", reading: null }]), Infinity);
});

test("signed out, unreadable or nearly used up: it stays, and the clock does what it does", async (t) => {
  for (const arrange of [
    (s: Setup) => void (s.usage.others.other = [s.limit("Session", 20, at(4 * HOUR)), s.limit("Week, all models", 95, at(90 * HOUR))]),
    (s: Setup) => void s.usage.down.push("other"),
    (s: Setup) => void s.world.closed.push("other"),
    (s: Setup) => void (s.world.accounts = ["claude"]),
    (s: Setup) => void (s.world.problem = "TDZ did not start this one"),
  ]) {
    const s = two(t);
    s.add("a");
    arrange(s);
    await stop(s);
    assert.deepEqual([s.world.switches, s.now()?.state, s.now()?.at], [[], "set", at(DUE)]);
  }
});

test("another account has room earlier than its own: it goes there then, read again first", async (t) => {
  for (const auto of [true, false]) {
    const s = two(t, { auto });
    const agent = s.add("a");
    s.usage.others.other = [s.limit("Session", 100, at(HOUR))];
    await stop(s);
    assert.deepEqual([s.now()?.state, s.now()?.at, s.now()?.auto], ["set", at(HOUR + MINUTE), true], "that is when it goes on");
    await s.goTo(HOUR);
    assert.equal(s.world.switches.length, 0);
    const asked = s.usage.askedAt.length;
    s.usage.others.other = [s.limit("Session", 0, null)];
    await s.goTo(HOUR + MINUTE);
    assert.deepEqual([s.world.switches, s.usage.askedAt.slice(asked)], [[["a", "other"]], [START + HOUR + MINUTE]]);
    s.opened();
    await s.server.clock.check();
    assert.equal(agent.sent.length, 1);
  }
});

test("that account is used up again by then: it waits for its own after all", async (t) => {
  const s = two(t);
  s.add("a");
  s.usage.others.other = [s.limit("Session", 100, at(HOUR))];
  await stop(s);
  s.usage.others.other = [s.limit("Session", 100, at(5 * HOUR))];
  await s.goTo(HOUR + MINUTE);
  assert.deepEqual([s.world.switches, s.now()?.state, s.now()?.at], [[], "set", at(DUE)]);
});

test("it was not looked for in time, the server being off: nothing is done late", async (t) => {
  const s = two(t);
  s.add("a");
  s.usage.others.other = [s.limit("Session", 100, at(HOUR))];
  await stop(s);
  s.usage.others.other = [s.limit("Session", 0, null)];
  s.restart(HOUR + 32 * MINUTE);
  await s.server.clock.check();
  assert.deepEqual([s.world.switches, s.now()?.at], [[], at(DUE)]);
});

// ---- once, and never back and forth --------------------------------------------------------------------------

test("the same reset never moves it twice, also when the person takes it back, and after a restart", async (t) => {
  const s = two(t);
  const agent = await moved(s, (s.add("a"), "a"));
  s.switching("opened", "claude");
  s.restart(HOUR);
  await stop(s);
  assert.deepEqual([s.world.switches.length, s.now()?.state, s.now()?.at], [1, "set", at(DUE)]);
  s.usage.limits = [s.limit("Session", 100, at(7 * HOUR))];
  await s.goTo(5 * HOUR);
  s.hook("clear");
  await stop(s);
  assert.equal(s.world.switches.length, 2, "the next one does");
  assert.equal(agent.sent.length, 1);
});

test("the new account stops it right away: nothing more until one of them has reset", async (t) => {
  const s = two(t);
  await moved(s, (s.add("a"), "a"));
  s.usage.others.other = [s.limit("Session", 100, at(4 * HOUR))];
  s.usage.limits = [s.limit("Session", 30, RESET)]; // (whatever the first one reads now)
  await s.goTo(MINUTE);
  await stop(s);
  assert.deepEqual([s.world.switches.length, s.now()?.at], [1, at(DUE)], "the first one resets earlier");
  s.restart(HOUR);
  s.usage.limits = [s.limit("Session", 0, null)];
  await s.goTo(HOUR + MINUTE);
  assert.equal(s.world.switches.length, 1);
  await s.goTo(DUE);
  assert.deepEqual(s.world.switches, [["a", "other"], ["a", "claude"]]);
});

test("stopped there hours later: that is another limit, and it may move on", async (t) => {
  const s = two(t);
  s.world.accounts.push("third");
  s.usage.others.third = [s.limit("Session", 60, at(4 * HOUR))];
  await moved(s, (s.add("a"), "a"));
  s.usage.others.other = [s.limit("Session", 100, at(4 * HOUR))];
  await s.goTo(HOUR);
  await stop(s);
  assert.deepEqual(s.world.switches, [["a", "other"], ["a", "third"]]);
});

test("the switch fails: not tried again for this limit, also once it is open where it was", async (t) => {
  const s = two(t);
  s.add("a");
  await stop(s);
  s.opened("a", "failed");
  assert.equal(s.now(), null);
  s.restart(MINUTE);
  s.change("a", { status: "running", switching: null });
  await stop(s);
  assert.deepEqual([s.world.switches.length, s.now()?.state], [1, "set"]);
});

test("the switch is refused: it stays, and nothing counts as used", async (t) => {
  const s = two(t);
  s.add("a");
  s.world.refuses = true;
  await stop(s);
  assert.deepEqual([s.now()?.state, s.rows.get("a")?.moving, s.rows.get("a")?.left], ["set", null, []]);
});

// ---- what runs in the background ---------------------------------------------------------------------------------

test("something runs in the background, or may: it stays, says so, and the clock waits as usual", async (t) => {
  for (const [what, arrange] of [
    ["counted under the box", (agent: Agent) => (agent.footer = ["⏵⏵ auto mode on · 2 shells · ↓ to manage"])],
    ["a list of agents", (agent: Agent) => agent.footer.push("", "  ⏺ main", "  ◯ general-purpose  Wa… 2m 14s")],
    ["cut off before it could say", (agent: Agent) => (agent.footer = ["⏵⏵ bypass permissions on · 1…"])],
    ["said above the box", (agent: Agent) => agent.above.push("✻ Worked for 2m · 1 shell still running")],
    ["a command below Claude", (_: Agent, s: Setup) => (s.world.commands = true)],
    ["the processes cannot be read", (_: Agent, s: Setup) => (s.world.commands = null)],
    ["hidden behind its own wait, and listed before", (agent: Agent, s: Setup) => ((agent.footer = OWN_WAIT), (s.world.listed = ["npm run dev"]))],
  ] as const) {
    const s = two(t);
    const agent = s.add("a");
    arrange(agent, s);
    await s.stop();
    await pass(s, 0, 30 * SECOND, 2 * SECOND);
    assert.deepEqual([s.world.switches, s.now()?.stays, s.now()?.at, agent.input], [[], true, what.startsWith("hidden") ? RESET : at(DUE), ""], what);
    s.restart(MINUTE);
    assert.equal(s.now()?.stays, true);
    s.hook("clear");
    assert.equal(s.now(), null);
  }
});

test("agents that stopped on the same limit are no work, nor is what it listed when its screen says that nothing runs", async (t) => {
  for (const [footer, listed] of [[OWN_WAIT, ["subagent: review"]], [OWN_WAIT, null], [["⏵⏵ auto mode on (shift+tab to cycle) · ← 2 agents"], ["npm run dev"]], [["? for shortcuts"], null]] as const) {
    const s = two(t);
    const agent = s.add("a");
    agent.footer = [...footer];
    s.world.listed = listed && [...listed];
    await stop(s);
    assert.equal(s.world.switches.length, 1, footer.join());
  }
});

test("Claude Code's own wait and its menu do not keep it; nothing is typed into either", async (t) => {
  for (const arrange of [(agent: Agent) => void (agent.footer = OWN_WAIT), (agent: Agent) => void (agent.instead = MENU)]) {
    const s = two(t);
    const agent = s.add("a");
    arrange(agent);
    await stop(s);
    assert.deepEqual([s.world.switches.length, agent.input], [1, ""]);
  }
});

const box = (above: string[], ...footer: string[]) => [...above, "", "─".repeat(51), "❯ ", "─".repeat(51), ...footer];
const LIMIT = ["⏺ I will look.", `  ⎿  ${SESSION_LIMIT}`, "     /upgrade to increase your usage limit."];
const STANDS: [string, string[], Stand["state"], Stand["background"]][] = [
  ["nothing runs", box(LIMIT, "  ⏵⏵ auto mode on (shift+tab to cycle)"), "free", "none"],
  ["nothing runs, and something else is cut off", box(LIMIT, "  ⏵⏵ bypass permissions on (shift+tab to cycle) · …"), "free", "none"],
  ["one counted, cut behind it", box(LIMIT, "  ⏵⏵ auto mode on · 1 shell · ↓ to manage · /tas…"), "free", "some"],
  ["tasks, cut off", box(LIMIT, "  ⏵⏵ auto mode on · 2 background tasks · ↓ to ma…"), "free", "some"],
  ["the count itself cut", box(LIMIT, "  ⏵⏵ bypass permissions on · 2 backgrou…"), "free", "unclear"],
  ["nothing left behind the mode", box(LIMIT, "  ⏵⏵ bypass permissions on ·…"), "free", "unclear"],
  ["a hint behind the mode", box(LIMIT, "  ⏵⏵ auto mode on · ← for agen…"), "free", "none"],
  ["a status line of the person's", box(LIMIT, "  ~/dev/shop main* ctx 48% and a long name that…"), "free", "none"],
  ["a workflow", box(LIMIT, "  1 background dynamic workflow · ↓ to manage"), "free", "some"],
  ["its own wait", box(LIMIT, "  Usage limit reached · limit resets 3:45pm", "  Continuing automatically at 3:45pm · esc to can…"), "free", "hidden"],
  ["its own wait beside the mode", box(LIMIT, "  ⏵⏵ auto mode on (shift+tab to cycle)", "  Usage limit reached · limit resets 3:45pm", "  Continuing automatically at 3:45pm · esc to can…"), "free", "none"],
  ["its menu", [...LIMIT, "", "What do you want to do?", "", "❯ 1. Stop and wait for limit to reset", "  2. Upgrade your plan", "", "Enter to confirm · Esc to cancel"], "menu", "hidden"],
  ["another menu", [...LIMIT, "", "Select model", "❯ 1. Default", "", "Enter to confirm · Esc to cancel"], "unclear", "unclear"],
  ["it went on since", box(["⏺ All done."], "  ⏵⏵ auto mode on (shift+tab to cycle)"), "gone", "none"],
  ["working", box([...LIMIT, "✻ Pondering… (48s · ↓ 2.5k tokens)"], "  ⏵⏵ auto mode on · esc to interrupt"), "working", "none"],
];
for (const [what, rows, state, background] of STANDS) {
  test(`in 51 columns, before a move: ${what}`, () => {
    assert.ok(rows.every((row) => row.length <= 51), "fits");
    assert.deepEqual(readStand({ rows, solid: rows, cursorRow: Math.max(0, rows.indexOf("❯ ")), bracketedPaste: true }), { state, background });
  });
}

test("text in its box, work, or a screen that says something else: it is looked at for some seconds and then left", async (t) => {
  for (const arrange of [
    (agent: Agent) => void (agent.typed = "wait, first"),
    (agent: Agent) => void (agent.footer = ["⏵⏵ auto mode on · esc to interrupt"]),
    (agent: Agent) => void (agent.above = ["⏺ All done."]),
    (agent: Agent) => void (agent.instead = ["Select model", "❯ 1. Default"]),
  ]) {
    const s = two(t);
    const agent = s.add("a");
    arrange(agent);
    await s.stop();
    await pass(s, 0, 40 * SECOND, 2 * SECOND);
    assert.deepEqual([s.world.switches, s.now()?.stays, s.now()?.at, agent.input], [[], false, at(DUE), ""]);
  }
});

test("the hook speaks before the limit is on the screen: it is looked at again", async (t) => {
  const s = two(t);
  const agent = s.add("a");
  agent.above = ["✻ Pondering… (48s · ↓ 2.5k tokens)", ""];
  await stop(s);
  assert.equal(s.world.switches.length, 0);
  agent.above = [`⎿  ${SESSION_LIMIT}`, ""];
  await s.goTo(2 * SECOND);
  assert.equal(s.world.switches.length, 1);
});

// ---- the person wins ------------------------------------------------------------------------------------------

test("whatever the person does before the move keeps the session where it is", async (t) => {
  for (const act of [
    (s: Setup) => s.type("h"),
    (s: Setup) => s.hook("clear"),
    (s: Setup) => void s.server.clock.cancel("a"),
    (s: Setup) => void s.settings.update({ autoSwitch: false }),
    (s: Setup) => s.choose("a", { autoSwitch: false }),
    (s: Setup) => s.switching("waiting"),
    (s: Setup) => s.end("a"),
  ]) {
    for (const auto of [true, false]) {
      const s = two(t, { auto });
      const agent = s.add("a");
      agent.above = ["⏺ not drawn yet"];
      await stop(s);
      act(s);
      agent.above = [`⎿  ${SESSION_LIMIT}`, ""];
      await pass(s, SECOND, 20 * SECOND, 2 * SECOND);
      assert.deepEqual([s.world.switches, agent.input], [[], ""], act.toString());
    }
  }
});

test("turned off for this reset: a later stop on it does not move the session either", async (t) => {
  const s = two(t);
  const agent = s.add("a");
  agent.above = ["⏺ not drawn yet"];
  await stop(s);
  s.server.clock.cancel("a");
  agent.above = [`⎿  ${SESSION_LIMIT}`, ""];
  await stop(s);
  assert.deepEqual([s.world.switches, s.now()?.state], [[], "limit"]);
});

test("a message set by hand waits: it is not moved", async (t) => {
  const s = two(t);
  s.add("a");
  await s.server.clock.set("a", { at: at(HOUR), message: "run the tests" });
  s.hook("limit", SESSION_LIMIT);
  await wait(80);
  await s.server.clock.check();
  assert.deepEqual([s.world.switches, s.now()?.message], [[], "run the tests"]);
});

test("whatever the person does after the move, before the message: nothing is typed", async (t) => {
  for (const act of [
    (s: Setup) => s.type("h"),
    (s: Setup) => s.hook("clear"),
    (s: Setup) => void s.server.clock.cancel("a"),
    (s: Setup) => void s.settings.update({ autoSwitch: false }),
    (s: Setup) => s.choose("a", { autoSwitch: false }),
    (s: Setup) => s.switching("opened", "claude"),
    (s: Setup) => s.end("a"),
  ]) {
    const s = two(t);
    const agent = s.add("a");
    await stop(s);
    agent.instead = ["Starting"];
    s.opened();
    await s.server.clock.check();
    act(s);
    agent.instead = null;
    await pass(s, SECOND, MINUTE);
    assert.deepEqual([agent.input, s.now()?.state ?? null, s.world.switches.length], ["", null, 1], act.toString());
  }
});

test("what the terminal answers to Claude Code's start is not typing", async (t) => {
  const s = two(t);
  const agent = s.add("a");
  await stop(s);
  agent.instead = ["Starting"];
  s.opened();
  s.type("\x1b[?1;2c\x1b[>0;276;0c\x1b[24;1R\x1b[?2026;2$y\x1b[?0u\x1b]11;rgb:0a0a/0b0b/0c0c\x1b\\\x1bP>|xterm.js(5.6.0)\x1b\\");
  agent.instead = null;
  await s.goTo(5 * SECOND);
  assert.equal(agent.sent.length, 1);
});

// ---- after the move ----------------------------------------------------------------------------------------------

test("a question at the reopening: nothing typed, the person is told at once, and it goes on when it is answered", async (t) => {
  const s = two(t);
  const agent = s.add("a");
  await stop(s);
  agent.instead = QUESTION;
  s.opened();
  await s.server.clock.check();
  assert.deepEqual([s.sessions.get("a")?.attention?.kind, agent.input, s.now()?.state], ["needs-input", "", "set"]);
  await pass(s, 5 * SECOND, 5 * MINUTE);
  s.type("1"); // the answer
  assert.equal(s.now()?.state, "set");
  agent.instead = null;
  await pass(s, 5 * MINUTE + 5 * SECOND, 10 * SECOND);
  assert.deepEqual([agent.sent, agent.entered, s.sessions.get("a")?.attention], [["continue working"], 0, null]);
});

test("a question nobody answers: after some minutes it says that nothing was sent, and never types", async (t) => {
  for (const [instead, reason] of [[QUESTION, "asking"], [["Something nobody has seen yet", " ❯ One way"], "asking"]] as const) {
    const s = two(t);
    const agent = s.add("a");
    await stop(s);
    agent.instead = [...instead];
    s.opened();
    await s.goTo(5 * SECOND);
    await pass(s, 25 * SECOND, 20 * MINUTE);
    assert.deepEqual([...reasonOf(s.now()), agent.input, s.sessions.get("a")?.attention?.kind], ["unsent", reason, "", "needs-input"]);
    agent.instead = null;
    await pass(s, 30 * MINUTE, MINUTE);
    assert.equal(agent.input, "");
  }
});

test("a slow start is no question: the person is called only after a while", async (t) => {
  const s = two(t);
  const agent = s.add("a");
  await stop(s);
  agent.instead = ["Starting"];
  s.opened();
  await pass(s, 0, 15 * SECOND);
  assert.deepEqual(s.world.questions, []);
  await s.goTo(25 * SECOND);
  assert.deepEqual(s.world.questions, ["asks"]);
});

test("text in the new box, or a used-up account: not sent, and said", async (t) => {
  const s = two(t);
  const agent = s.add("a");
  await stop(s);
  agent.typed = "an old draft";
  s.opened();
  await s.server.clock.check();
  assert.deepEqual([...reasonOf(s.now()), agent.input], ["unsent", "typed", ""]);

  const full = two(t);
  const other = full.add("a");
  await stop(full);
  full.usage.others.other = [full.limit("Session", 100, at(4 * HOUR))];
  full.opened();
  await full.goTo(2 * MINUTE);
  assert.deepEqual([other.input, full.world.switches.length, full.now()?.at], ["", 1, at(DUE)]);
});

test("several sessions stop together: one after the other, each with the accounts read again", async (t) => {
  const s = two(t);
  const ids = ["a", "b", "c"];
  for (const id of ids) s.add(id);
  for (const id of ids) await stop(s, id);
  assert.deepEqual(s.world.switches, [["a", "other"]], "the others wait for the first");
  await s.goTo(10 * SECOND);
  s.opened("a");
  await s.server.clock.check();
  assert.deepEqual(s.world.switches.map(([id]) => id), ["a", "b"]);
  s.usage.others.other = [s.limit("Session", 97, at(4 * HOUR))];
  await s.goTo(20 * SECOND);
  s.opened("b");
  await s.server.clock.check();
  assert.deepEqual([s.world.switches.length, s.now("c")?.at], [2, at(DUE)], "no room for the third");
  await pass(s, 30 * SECOND, MINUTE);
  assert.deepEqual(ids.map((id) => s.agents.get(id)!.sent.length), [1, 1, 0]);
});

// ---- restarts of the server ----------------------------------------------------------------------------------------

test("a restart before, during and after the move, and before the message", async (t) => {
  // before: nothing has begun
  const before = two(t);
  const agent = before.add("a");
  agent.above = ["⏺ not drawn yet"];
  await stop(before);
  before.restart(MINUTE);
  agent.above = [`⎿  ${SESSION_LIMIT}`, ""];
  await before.goTo(MINUTE);
  assert.equal(before.world.switches.length, 1);
  // during: it is carried on with, and opens
  before.restart(2 * MINUTE);
  assert.equal(before.now()?.state, "set");
  agent.instead = ["Starting"];
  before.opened();
  assert.deepEqual([before.world.switches.length, before.now()?.limit], [1, null]);
  // after, with the message still to go out
  before.restart(3 * MINUTE);
  agent.instead = null;
  await before.goTo(3 * MINUTE);
  await before.goTo(3 * MINUTE + 5 * SECOND);
  assert.equal(agent.sent.length, 1);
  before.restart(4 * MINUTE);
  await pass(before, 4 * MINUTE, 3 * HOUR, MINUTE);
  assert.deepEqual([agent.sent.length, before.world.switches.length, before.sessions.get("a")?.moved?.to], [1, 1, "other"]);
});

test("the server stops after it wrote the move down and before it began: it begins again", async (t) => {
  const s = two(t);
  s.add("a");
  await stop(s);
  s.change("a", { switching: null });
  s.restart(MINUTE);
  await s.server.clock.check();
  await s.server.clock.check();
  assert.equal(s.world.switches.length, 2);
  s.opened();
  assert.equal(s.rows.get("a")?.left.length, 1);
});

test("it was moved, and the server was off for an hour before the message: not sent", async (t) => {
  const s = two(t);
  const agent = s.add("a");
  await stop(s);
  agent.instead = ["Starting"];
  s.opened();
  await s.server.clock.check();
  agent.instead = null;
  s.restart(HOUR);
  await s.goTo(HOUR);
  assert.deepEqual([...reasonOf(s.now()), agent.input], ["unsent", "missed", ""]);
});

test("the time it is told about is its own account's; the usage could not be read at first", async (t) => {
  const s = two(t, { readAgainMs: [40] });
  s.add("a");
  s.usage.fails = true;
  s.hook("limit", SESSION_LIMIT);
  await until(() => s.now() !== null, "the limit to be noticed");
  assert.deepEqual([s.now()?.at, s.world.switches], [null, []]);
  s.usage.fails = false;
  await until(() => s.world.switches.length === 1, "the move");
});
