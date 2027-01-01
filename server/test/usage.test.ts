// When the accounts are asked for their usage, and asking the (stand-in) CLIs themselves.
import { after, before, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Session, UsageReading } from "../../shared/api.ts";
import { createAccounts } from "../src/accounts/index.ts";
import { createAccountStore } from "../src/db/accounts.ts";
import { openDatabase } from "../src/db/database.ts";
import type { Db } from "../src/db/database.ts";
import { createSettingsStore, defaultSettings } from "../src/db/settings.ts";
import { createUsageStore } from "../src/db/usage.ts";
import { converse, readerEnv } from "../src/usage/cli-process.ts";
import { createUsage } from "../src/usage/index.ts";
import { readAccount } from "../src/usage/read.ts";
import type { Account, Answer } from "../src/usage/read.ts";
import { openEvents, startTestServer, tempDir, testConfig, until } from "./helpers.ts";

const MINUTE = 60_000;
const START = Date.parse("2027-01-01T12:00:00Z");

const good = (percent = 10, resetsAt: string | null = null): Answer => ({ reading: { plan: null, credits: null, limits: [{ name: "Session", percent, resetsAt, severity: null, active: true }] } });
const failed: Answer = { problem: { kind: "failed", detail: "did not answer" } };

/** A usage service on a clock of its own, whose accounts answer what `answers` says. */
function service(t: TestContext, db: Db = openDatabase(":memory:")) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: START });
  const settings = createSettingsStore(db, defaultSettings(false));
  const home = tempDir();
  const accounts = createAccounts({ store: createAccountStore(db), home, env: {}, log: () => {} });
  const asked: string[] = [];
  /** When a session with each CLI was last started, and the ones with the stand-ins. */
  const started: Record<string, number> = { claude: START, codex: START, "fake-claude": START, "fake-codex": START };
  const listeners = new Set<() => void>();
  const signingIn = new Set<string>();
  const sessions = {
    inUse: (agent: string, since: number, fakes: boolean) => [agent, ...(fakes ? [`fake-${agent}`] : [])].some((key) => (started[key] ?? 0) >= since),
    inAccount: (id: string) => (signingIn.has(id) ? [{ signIn: true } as Session] : []),
    onChange(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const start = (key: string) => {
    started[key] = Date.now();
    listeners.forEach((listener) => listener());
  };
  const answers: Record<string, Answer | Promise<Answer>> = { claude: good(), codex: good() };
  const usage = createUsage({
    store: createUsageStore(db), settings, accounts, sessions, home, env: {}, dataDir: tempDir(), fakeAgentBin: "/fake", log: () => {},
    read: async ({ cli, variables }) => {
      const key = variables.CLAUDE_CONFIG_DIR ? basename(variables.CLAUDE_CONFIG_DIR) : cli;
      asked.push(key);
      return answers[key] ?? good();
    },
  });
  t.after(() => usage.close());
  /** Lets time pass and everything that is due then happen; says who was asked meanwhile. */
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 30_000) {
      t.mock.timers.tick(Math.min(left, 30_000));
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
    return asked.splice(0);
  };
  const account = (id: string) => usage.get().accounts.find((a) => a.id === id)!;
  return { usage, settings, accounts, signingIn, answers, pass, account, db, started, start };
}

test("nobody is asked without a page; with one, at once and then every ten minutes", async (t) => {
  const { usage, pass, account } = service(t);
  assert.deepEqual(await pass(60 * MINUTE), []);
  usage.turnDone("claude");
  assert.deepEqual(await pass(1), []);
  usage.pagesConnected(1);
  assert.deepEqual(await pass(2000), ["claude", "codex"]);
  assert.equal(account("claude").reading?.limits[0]?.percent, 10);
  usage.pagesConnected(2); // another page changes nothing
  assert.deepEqual(await pass(9 * MINUTE), []);
  assert.deepEqual(await pass(2 * MINUTE), ["claude", "codex"]);
  usage.pagesConnected(0);
  assert.deepEqual(await pass(60 * MINUTE), []);
});

test("a finished turn and an opened panel ask sooner, refresh asks now", async (t) => {
  const { usage, pass } = service(t);
  usage.pagesConnected(1);
  await pass(2000);
  usage.ask(false);
  assert.deepEqual(await pass(1), []);
  await pass(3 * MINUTE);
  usage.turnDone("codex");
  assert.deepEqual(await pass(1), []);
  usage.ask(false);
  assert.deepEqual(await pass(1), ["claude", "codex"]);
  await pass(6 * MINUTE);
  usage.turnDone("codex");
  usage.turnDone("shell");
  assert.deepEqual(await pass(1), ["codex"]);
  usage.ask(true);
  assert.deepEqual(await pass(1), ["claude", "codex"]);
});

test("a limit that has reset is read again without waiting for the ten minutes", async (t) => {
  const { usage, answers, pass } = service(t);
  answers.claude = good(90, new Date(START + 3 * MINUTE).toISOString());
  usage.pagesConnected(1);
  await pass(2000);
  assert.deepEqual(await pass(2 * MINUTE), []);
  assert.deepEqual(await pass(2 * MINUTE), ["claude"]);
  assert.deepEqual(await pass(4 * MINUTE), [], "and only once when the CLI still says the old time");
});

test("one at a time, and an account is not in line twice", async (t) => {
  const { usage, answers, pass, account } = service(t);
  let answer = (_: Answer) => {};
  answers.claude = new Promise<Answer>((resolve) => (answer = resolve));
  usage.pagesConnected(1);
  assert.deepEqual(await pass(2000), ["claude"]);
  assert.deepEqual([account("claude").checking, account("codex").checking], [true, true]);
  usage.ask(true);
  usage.ask(true);
  assert.deepEqual(await pass(5 * MINUTE), []);
  answer(good());
  assert.deepEqual(await pass(1), ["codex"]);
  assert.deepEqual([account("claude").checking, account("codex").checking], [false, false]);
});

test("a failure keeps the last reading, and the pauses grow; refresh does not wait", async (t) => {
  const { usage, answers, pass, account } = service(t);
  usage.pagesConnected(1);
  await pass(2000);
  answers.claude = failed;
  usage.ask(true);
  await pass(1);
  assert.deepEqual([account("claude").reading?.limits[0]?.percent, account("claude").problem?.kind], [10, "failed"]);
  const tries: number[] = [];
  for (let minute = 1; minute <= 240; minute++) if ((await pass(MINUTE)).includes("claude")) tries.push(minute);
  const gaps = tries.map((at, i) => at - (tries[i - 1] ?? 0));
  assert.deepEqual(gaps.slice(0, 5).map((gap) => Math.round(gap / 5) * 5), [5, 10, 20, 40, 60]);
  usage.ask(false);
  assert.deepEqual((await pass(1)).includes("claude"), false);
  answers.claude = good(50);
  usage.ask(true);
  assert.ok((await pass(1)).includes("claude"));
  assert.deepEqual([account("claude").reading?.limits[0]?.percent, account("claude").problem], [50, null]);
});

test("the last reading survives a restart; one of somebody who signed out does not", async (t) => {
  const db = openDatabase(":memory:");
  const first = service(t, db);
  first.usage.pagesConnected(1);
  await first.pass(2000);
  first.answers.codex = { problem: { kind: "signed-out", detail: null } };
  first.usage.ask(true);
  await first.pass(1);
  first.usage.close();
  t.mock.timers.reset();
  const { usage, account, pass } = service(t, db);
  assert.equal(account("claude").reading?.limits[0]?.percent, 10);
  assert.equal(account("codex").reading, null);
  usage.pagesConnected(1);
  assert.deepEqual(await pass(2000), ["codex"], "what is still fresh is not read again");
});

test("a CLI that is never to be shown is not asked and not listed; the stand-ins' numbers are kept apart", async (t) => {
  const { usage, settings, pass } = service(t);
  settings.update({ usage: { claude: "never" } });
  usage.pagesConnected(1);
  assert.deepEqual(await pass(2000), ["codex"]);
  assert.deepEqual(usage.get().accounts.map((a) => a.id), ["codex"]);
  usage.ask(true);
  assert.deepEqual(await pass(1), ["codex"]);
  settings.update({ usage: { claude: "auto" } });
  assert.deepEqual(await pass(1), ["claude"]);
  settings.update({ fakeAgents: true });
  assert.deepEqual([usage.get().fake, usage.get().accounts.map((a) => a.reading)], [true, [null, null]]);
  assert.deepEqual(await pass(1), ["claude", "codex"]);
  settings.update({ fakeAgents: false });
  assert.equal(usage.get().accounts[0]?.reading?.limits[0]?.percent, 10);
});

test("a CLI that is not in use is neither asked nor listed; it comes with its first session and goes after thirty days", async (t) => {
  const { usage, pass, started, start } = service(t);
  const shown = () => usage.get().accounts.map((a) => a.id);
  delete started.codex;
  start("claude");
  let told = 0;
  usage.onChange(() => told++);
  usage.pagesConnected(1);
  assert.deepEqual([shown(), await pass(2000)], [["claude"], ["claude"]]);
  usage.ask(true);
  usage.turnDone("codex");
  assert.deepEqual(await pass(1), ["claude"]);
  const before = told;
  start("claude"); // (nothing comes or goes)
  assert.equal(told, before);
  start("codex");
  assert.deepEqual([shown(), told > before], [["claude", "codex"], true]);
  assert.deepEqual(await pass(1), ["codex"], "read at once");
  // the clock moves on, and only claude is used again
  t.mock.timers.setTime(START + 30 * 24 * 60 * MINUTE);
  start("claude");
  await pass(1);
  const last = told;
  assert.deepEqual(await pass(2 * MINUTE), []);
  assert.deepEqual([shown(), told > last], [["claude"], true], "the pages are told without anything else happening");
});

test("a choice made by hand wins over what is in use; the stand-ins' sessions count only while they are on", async (t) => {
  const { usage, settings, started } = service(t);
  const shown = () => usage.get().accounts.map((a) => a.id);
  delete started.codex;
  assert.deepEqual(shown(), ["claude"]);
  settings.update({ usage: { claude: "never", codex: "always" } });
  assert.deepEqual(shown(), ["codex"]);
  settings.update({ usage: { claude: "never", codex: "auto" } });
  assert.deepEqual(shown(), []);
  settings.update({ fakeAgents: true });
  assert.deepEqual(shown(), ["codex"]);
});

test("each account is read by itself: shown without being used, not while its sign-in runs, and right after that", async (t) => {
  const { usage, settings, accounts, signingIn, answers, pass, account, started } = service(t);
  delete started.claude;
  delete started.codex;
  assert.deepEqual(usage.get().accounts, []);
  const work = accounts.add({ cli: "claude", name: "Work", share: false });
  signingIn.add(work.id);
  answers[".claude-work"] = { problem: { kind: "signed-out", detail: null } };
  assert.deepEqual(usage.get().accounts.map((a) => [a.id, a.name, a.color]), [["claude", "Claude", null], [work.id, "Work", work.color]]);
  usage.pagesConnected(1);
  assert.deepEqual(await pass(2000), ["claude"]);
  usage.ask(true);
  assert.deepEqual(await pass(1), ["claude"]);
  // left without signing in
  signingIn.clear();
  usage.signInEnded(work.id);
  assert.deepEqual(await pass(1), [".claude-work"]);
  assert.deepEqual([account(work.id).problem?.kind, account(work.id).reading], ["signed-out", null]);
  // and signed in at the second try, with no page looking: read at once all the same
  usage.pagesConnected(0);
  answers[".claude-work"] = good(77);
  usage.signInEnded(work.id);
  assert.deepEqual(await pass(1), [".claude-work"]);
  assert.deepEqual([account(work.id).reading?.limits[0]?.percent, account("claude").reading?.limits[0]?.percent], [77, 10]);
  // a turn is the account's whose session it was
  usage.pagesConnected(1);
  await pass(6 * MINUTE);
  usage.turnDone(work.id);
  assert.deepEqual(await pass(1), [".claude-work"]);
  settings.update({ usage: { claude: "never" } });
  assert.deepEqual(usage.get().accounts, []);
  settings.update({ usage: { claude: "auto" } });
  accounts.remove(work.id, 0);
  assert.deepEqual(usage.get().accounts, [], "without an added account it is the use that counts again");
});

// ---- the stand-in CLIs, as real processes -------------------------------------------------------

const cwd = tempDir();
const env = (usage: string) => ({ ...process.env, SHELL: "/bin/sh", FAKE_AGENT_SPEED: "0", FAKE_AGENT_USAGE: usage });
const { fakeAgentBin } = testConfig(cwd);
const accountOf = (cli: "claude" | "codex"): Account => ({ cli, variables: {} });
const ask = (cli: "claude" | "codex", scene: string, timeoutMs = 20_000) =>
  readAccount(accountOf(cli), { env: env(scene), cwd, fakeAgentBin, signal: new AbortController().signal, timeoutMs: { claude: timeoutMs, codex: timeoutMs } });

for (const cli of ["claude", "codex"] as const) {
  test(`${cli}: the stand-in's answers are read, whatever they are`, async () => {
    const names = async (scene: string) => ((await ask(cli, scene)) as { reading: UsageReading }).reading.limits.map((l) => l.name);
    const kind = async (scene: string) => ((await ask(cli, scene)) as { problem: { kind: string } }).problem.kind;
    assert.deepEqual(await names("normal"), cli === "claude" ? ["Session", "Week, all models", "Week, Fable"] : ["5 hours", "Week", "Reviews, week"]);
    assert.deepEqual(await names("none"), []);
    assert.equal((await names("partial")).length, cli === "claude" ? 3 : 2);
    assert.equal(await kind("signed-out"), "signed-out");
    assert.equal(await kind("api-key"), "no-limits");
    assert.deepEqual(await ask(cli, "broken"), { problem: { kind: "failed", detail: "ended without an answer" } });
  });
}

test("a CLI that hangs is killed, and does not keep the next try from working", async () => {
  assert.deepEqual(await ask("codex", "hang", 1500), { problem: { kind: "failed", detail: "did not answer within 2 s" } });
  assert.ok("reading" in (await ask("codex", "normal")));
});

test("a command the login shell cannot find is not a failure but a CLI that is not there", async () => {
  const home = tempDir();
  const answer = await readAccount(accountOf("codex"), { env: { SHELL: "/bin/sh", PATH: "/usr/bin:/bin", HOME: home }, cwd, fakeAgentBin: join(home, "nothing"), signal: new AbortController().signal });
  assert.deepEqual(answer, { problem: { kind: "not-found", detail: null } });
});

test("the CLI gets the account's folder and nothing an agent or tmux around the server left", async () => {
  const given = readerEnv({ SHELL: "/bin/sh", PATH: process.env.PATH, CLAUDECODE: "1", CLAUDE_CONFIG_DIR: "/x", TMUX: "a", TMUX_TMPDIR: "b", TDZ_PORT: "1", KEPT: "yes" });
  assert.deepEqual(Object.keys(given).filter((key) => /CLAUDE|TMUX|TDZ/.test(key)), []);
  const script = join(cwd, "say");
  writeFileSync(script, '#!/bin/sh\necho "noise"\nprintf \'{"dir":"%s","kept":"%s"}\\n\' "$CODEX_HOME" "$KEPT"\n', { mode: 0o755 });
  const { result, leftover } = await converse({ command: script, variables: { CODEX_HOME: "/some where" }, cwd, env: given, timeoutMs: 10_000, signal: new AbortController().signal, onMessage: (message) => message });
  assert.deepEqual([result, leftover], [{ answer: { dir: "/some where", kept: "yes" } }, null]);
});

// ---- the API ------------------------------------------------------------------------------------

let server: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  mkdirSync(cwd, { recursive: true });
  server = await startTestServer({ usage: { settleMs: 0, read: async (account) => (account.cli === "claude" ? good(33) : failed) } });
});
after(() => server.destroy());

test("the readings reach a page over its socket, and the API hands them out", async () => {
  const events = await openEvents(server);
  // nobody has used either of them here yet
  assert.deepEqual(await until(() => events.usage[0], "the usage to be told"), { fake: true, accounts: [] });
  const { body: session } = await server.api("POST", "/sessions", { profileId: "claude", cwd: server.home });
  await until(() => events.usage.at(-1)?.accounts[0]?.reading, "claude to come and be read");
  assert.deepEqual(events.usage.at(-1)!.accounts.map((a) => a.cli), ["claude"]);
  await server.api("POST", `/sessions/${session.id}/kill`);
  await until(async () => (await server.api("GET", `/sessions/${session.id}`)).body.status === "exited", "the session to end");
  assert.equal((await server.api("DELETE", `/sessions/${session.id}`)).status, 204);
  await server.api("PATCH", "/settings", { usage: { codex: "always" } });
  const settled = await until(() => events.usage.find((u) => u.accounts.length === 2 && u.accounts.every((a) => !a.checking && (a.reading || a.problem))), "both accounts to be read");
  assert.equal(settled.fake, true);
  assert.deepEqual(settled.accounts.map((a) => [a.name, a.reading?.limits[0]?.percent, a.problem?.detail]), [["Claude", 33, undefined], ["Codex", undefined, "did not answer"]]);
  assert.deepEqual((await server.api("GET", "/usage")).body, settled);
  assert.equal((await server.api("POST", "/usage/read", { refresh: 1 })).status, 400);
  assert.equal((await server.api("POST", "/usage/read", { refresh: true })).body.accounts[0].checking, true);
  await server.api("PATCH", "/settings", { usage: { codex: "never" } });
  await until(() => events.usage.at(-1)?.accounts.length === 1, "the account that is no longer shown to go");
  await events.close();
});
