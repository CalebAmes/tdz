// Moving one running Claude session to another account ("Switching" in shared/api.ts): Claude is closed and opened again with the
// same conversation, in the same TDZ session.
//
// The steps are stored before they are taken, so that a server that stops in between knows at its next start what to carry on
// with, and each can be taken again without harm:
//   waiting    nothing has happened yet; a turn is running
//   closing    Claude is told to end, and given the time to. Until it is gone nothing is started.
//   starting   it is gone. What runs in the session from here on is the new one: if something does, it is not started again.
//   opened     it runs in the other account. If it ends by itself before anything was said there, the switch has failed.
//   failed     the record is back in the account it came from, with the conversation it had
// Claude gets "--resume" and the id its own hooks reported, and is told not to ask about the account; whatever else it asks is for the
// person to answer.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BUSY_WINDOW_MS } from "../../../shared/api.ts";
import type { AccountSwitch, SwitchCheck } from "../../../shared/api.ts";
import { isSignIn } from "../accounts/index.ts";
import type { Accounts } from "../accounts/index.ts";
import { exportLines } from "../accounts/variables.ts";
import { isDir } from "../disk.ts";
import { badInput, wrongState } from "../errors.ts";
import { CLAUDE_SETTINGS_FILE } from "../signals/inject.ts";
import { forgetRun, rememberTmux, rememberedTmux, tmuxNameFor } from "../tmux/launch.ts";
import type { TmuxClient } from "../tmux/launch.ts";
import { claudeRunsCommands, growTree, programsBelow, signalTree } from "../tmux/process-tree.ts";
import type { Tree } from "../tmux/process-tree.ts";
import { nextConversation, parseClaudeNote } from "./conversation.ts";
import type { StoredSwitch } from "./conversation.ts";
import type { HostApi, HostLink, HostMeta } from "./host.ts";
import type { Entry, TmuxPort } from "./manager.ts";
import { withProject } from "./pipeline.ts";
import type { Launch } from "./pipeline.ts";
import { resumeCommand } from "./resume-command.ts";

/** Claude is told to end at once, again after this long, is killed after twice and given up on after three times this long. */
const CLOSE_STEP_MS = 12_000;
/** What it had running in the background gets this long after it, before it is killed. */
const LEFTOVER_MS = 2000;
/** What else has to go before a new start: its host, its pane. */
const GONE_MS = 10_000;
const LOOK_MS = 150;
/** A session counts as done with its turn when it has looked so for this long: another prompt may be next in line. */
const SETTLED_MS = 1200;
/** A turn always shows that it goes on. One that printed nothing for this long was interrupted, which no hook tells. */
const TURN_QUIET_MS = 20_000;
/** Claude paints its last words after it said that the turn is over. */
const LAST_PAINT_MS = 3000;
/** After a restart of this server, how often a start that was under way is looked for. */
const FIND_ATTEMPTS = 8;

/** "This session belongs to another account": the person chose the account, or had TDZ choose it (the variable is in Claude Code's changelog). */
const NO_ACCOUNT_QUESTION = exportLines({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: "1" });

const SEND_FIRST = "Send it one message first. TDZ does not know yet which conversation it is in.";

export type SwitchingContext = {
  host: HostApi;
  accounts: Pick<Accounts, "find" | "rows" | "setup" | "moveProblem">;
  tmux: TmuxPort | undefined;
  env: NodeJS.ProcessEnv;
  closeStepMs?: number;
  log: (message: string) => void;
  dirOf(id: string): string;
  /** False once the server closes, or the session was removed: then nothing more is done here. */
  goesOn(entry: Entry): boolean;
  /** Why no other session can be started now, or null. */
  full(): string | null;
  /** Stores the record and tells everyone. */
  save(entry: Entry): void;
  /** Steps 2 to 6 of the launch pipeline for this session, with another command. */
  plan(entry: Entry, command: string, setup: string, tmux: { client: TmuxClient; name: string } | null): Launch;
  meta(entry: Entry, made: Launch): Promise<HostMeta>;
  settle(entry: Entry): Promise<void>;
  follow(entry: Entry, link: HostLink): void;
  /** An ended session is to run again. */
  wake(entry: Entry): void;
  /** What Claude said or asked until now is over. */
  hush(entry: Entry): void;
};

const isLive = (entry: Entry) => entry.record.status === "starting" || entry.record.status === "running";
/** Between two Claudes: what ends now is not the session. */
export const isBetween = ({ record: { switching } }: Entry) => switching?.phase === "closing" || switching?.phase === "starting";

/** As the app sees it. Going back after a failure reads as a switch the other way, which has nothing to say once it is done. */
export function publicSwitch(stored: StoredSwitch | null): AccountSwitch | null {
  if (!stored || (stored.phase === "opened" && stored.quiet)) return null;
  const { phase, at, reason } = stored;
  const between = phase === "closing" || phase === "starting";
  const [from, to] = stored.back && between ? [stored.to, stored.from] : [stored.from, stored.to];
  return { from, to, phase: between ? "switching" : phase, at, reason };
}

export type Switching = ReturnType<typeof createSwitching>;

export function createSwitching(context: SwitchingContext) {
  const { host, accounts, tmux, env, log } = context;
  const stepMs = context.closeStepMs ?? CLOSE_STEP_MS;
  const waiting = new Map<Entry, NodeJS.Timeout>();
  const nameOf = (id: string) => accounts.find(id)?.name ?? "that account";
  const target = ({ back, from, to }: StoredSwitch) => (back ? from : to);

  /** For leaving a step when the server closes: nothing has failed, the next start carries on. */
  class Left extends Error {}
  function stay(entry: Entry) {
    if (!context.goesOn(entry)) throw new Left();
  }

  // ---- what can be switched ----------------------------------------------------------------------
  /** In the middle of a turn, as far as the hooks and the screen tell. */
  function isWorking(entry: Entry): boolean {
    const { conversation, lastOutputAt } = entry.record;
    if (conversation?.said === false) return false; // (it prints while it starts)
    if (entry.attention?.kind === "needs-input") return true;
    const now = Date.now();
    const quiet = lastOutputAt === null ? Infinity : now - Date.parse(lastOutputAt);
    if (conversation?.working) return quiet < TURN_QUIET_MS;
    // No turn by the hooks. Something in the background may have woken it all the same: then it prints, and not because somebody types or changes the size.
    return quiet < BUSY_WINDOW_MS && now - entry.touchedAt > BUSY_WINDOW_MS + 1000 && now - quiet > entry.turnEndedAt + LAST_PAINT_MS;
  }

  /** The command that opens the conversation again. */
  function commandFor(entry: Entry) {
    const { originalCommand, project, conversation } = entry.record;
    return resumeCommand(withProject(originalCommand, project !== null), conversation?.said ? conversation.id : null);
  }

  /** Why this session cannot be switched, whichever the account; null when it can. */
  function problemOf(entry: Entry): string | null {
    const { record } = entry;
    if (record.tmux?.role === "attach") return "TDZ did not start this one: it only shows a tmux session. Only sessions started in TDZ can be switched.";
    if (record.account === null || accounts.find(record.account)?.cli !== "claude" || isSignIn(record.originalCommand)) return "Only Claude Code sessions can be switched.";
    if (!isLive(entry)) return "It is not running.";
    for (const folder of [record.cwd, record.project]) if (folder !== null && !isDir(folder)) return `Its folder is gone: ${folder}`;
    if (record.conversation === null) {
      const hooked = existsSync(join(context.dirOf(record.id), CLAUDE_SETTINGS_FILE));
      return hooked ? SEND_FIRST : "It was started without TDZ's hooks, so TDZ cannot know which conversation it is in.";
    }
    const { problem } = commandFor(entry);
    return problem === null ? null : `TDZ cannot open this one again by itself: ${problem}.`;
  }

  function accountProblem(entry: Entry, account: string): string | null {
    const { account: from, conversation } = entry.record;
    if (from === null || conversation === null) return SEND_FIRST;
    if (conversation.said && conversation.file === null) return SEND_FIRST;
    return accounts.moveProblem(from, account, conversation.said ? conversation.file : null);
  }

  // ---- the steps ---------------------------------------------------------------------------------
  function step(entry: Entry, change: Partial<StoredSwitch>) {
    entry.record.switching = { ...entry.record.switching!, ...change };
    context.save(entry);
  }

  /** Waits until `done`; false when that took longer than `ms`. tmux not answering is no answer. */
  async function until(entry: Entry, ms: number, done: () => boolean | Promise<boolean>): Promise<boolean> {
    for (const deadline = Date.now() + ms; ; await delay(LOOK_MS)) {
      stay(entry);
      if (await Promise.resolve(done()).catch(() => false)) return true;
      if (Date.now() > deadline) return false;
    }
  }

  /** Ends Claude, and only then what it had running. `root`: the process the session was started with. `isOver`: nothing of the session is left. */
  async function endClaude(entry: Entry, root: number, isOver: () => boolean | Promise<boolean>) {
    const claude = (await programsBelow(root, env)) ?? [];
    let tree: Tree = (await growTree(new Map(), claude, env)) ?? new Map();
    if (claude.length === 0) entry.link?.stop("polite"); // (no such process to be seen: the host knows how to end what it runs)
    const tell = (signal: NodeJS.Signals) => signalTree(new Map(claude.map((pid) => [pid, pid])), signal);
    // To Claude alone: told to end, it writes down what it has, and takes its own helpers along.
    tell("SIGTERM");
    const gone = async () => {
      tree = (await growTree(tree, [], env)) ?? tree; // (also what it started since)
      return claude.length > 0 && !claude.some((pid) => host.isAlive(pid)) ? true : isOver();
    };
    if (!(await until(entry, stepMs, gone))) {
      tell("SIGTERM");
      if (!(await until(entry, stepMs, gone))) {
        signalTree(tree, "SIGKILL");
        if (!(await until(entry, stepMs, gone))) throw new Error("Claude did not close.");
      }
    }
    if (tree.size > 0) {
      signalTree(tree, "SIGTERM");
      const swept = async () => (tree = (await growTree(tree, [], env)) ?? tree).size === 0;
      if (!(await until(entry, LEFTOVER_MS, swept))) signalTree(tree, "SIGKILL");
    }
    if (!(await until(entry, GONE_MS, isOver))) throw new Error("The terminal Claude ran in did not close.");
  }

  async function close(entry: Entry) {
    const { record } = entry;
    if (!entry.link) await context.settle(entry); // (the server was restarted in the middle)
    stay(entry);
    if (record.tmux && tmux) {
      const known = rememberedTmux(context.dirOf(record.id));
      const stored = record.switching!.pane;
      const again = stored === null ? null : await tmux.paneNow(stored);
      // (the same pane, and not one of a later tmux server with the same number)
      const pane = again && known?.panes.includes(again.pid) ? again : await tmux.holdPane(record.tmux.name, known);
      if (!pane) return;
      step(entry, { pane: pane.id });
      if (pane.dead) return;
      return endClaude(entry, pane.pid, async () => (await tmux.paneNow(pane.id))?.dead !== false);
    }
    const state = entry.link?.state ?? host.readState(context.dirOf(record.id));
    if (!state) return;
    const isOver = () => !host.isAlive(state.hostPid);
    if (isOver()) return;
    if (state.status === "exited" || state.childPid === null) {
      if (!(await until(entry, GONE_MS, isOver))) throw new Error("The terminal Claude ran in did not close.");
      return;
    }
    await endClaude(entry, state.childPid, isOver);
  }

  /** The session's host, if one answers and its command runs. */
  async function running(entry: Entry): Promise<HostLink | null> {
    const link = await host.connect(entry.record.socketPath).catch(() => null);
    if (link && link.state.status !== "exited") return link;
    link?.close();
    return null;
  }

  async function open(entry: Entry, resumed: boolean) {
    const { record } = entry;
    const { pane: held, conversation } = record.switching!;
    const dir = context.dirOf(record.id);
    const account = target(record.switching!);
    record.account = account;
    record.conversation = conversation && { ...conversation, working: false };
    entry.background = null;
    context.save(entry);

    const pane = held !== null && tmux ? await tmux.paneNow(held) : null;
    const known = rememberedTmux(dir);
    const remember = (pid: number) => known && rememberTmux(dir, { id: known.id, panes: [...new Set([...known.panes.filter((other) => other !== pane?.pid), pid])] });
    if (pane && !pane.dead) return void remember(pane.pid); // it was empty when this step began: what is in it is the new one
    for (let attempt = 0; resumed && pane === null && attempt < FIND_ATTEMPTS; attempt++) {
      const link = await running(entry);
      stay(entry);
      if (link) return context.follow(entry, link);
      await delay(LOOK_MS * 2);
    }

    const { command, problem } = commandFor(entry);
    if (command === null) throw new Error(`TDZ cannot open it again by itself: ${problem}.`);
    const setup = NO_ACCOUNT_QUESTION + accounts.setup(account);
    let client: TmuxClient | null = null;
    if (record.tmux) {
      client = (await tmux?.client()) ?? null;
      if (!tmux || client === null) throw new Error("tmux is not available.");
    }
    stay(entry);
    if (pane !== null && client !== null && tmux && record.tmux) {
      forgetRun(dir, false);
      record.command = context.plan(entry, command, setup, { client, name: tmuxNameFor(record.id) }).command;
      context.save(entry);
      await tmux.respawnPane(pane.id, dir);
      const now = await tmux.paneNow(pane.id).catch(() => null);
      if (now) remember(now.pid);
      return;
    }
    if (record.tmux && tmux) {
      // Its tmux session went with its last pane. One that is still there holds something else, which "new-session -A" would show as if it were Claude.
      const left = await tmux.has(record.tmux.name, known);
      if (left !== false) throw new Error(left ? "The pane Claude ran in was closed, and something else is in its tmux session." : "tmux did not answer.");
      record.tmux = { name: tmuxNameFor(record.id), role: "launch" };
    }
    // The host on its way out removes the socket as it leaves.
    const last = host.readState(dir)?.hostPid;
    if (last !== undefined && !(await until(entry, GONE_MS, () => !host.isAlive(last)))) throw new Error("The terminal Claude ran in did not close.");
    forgetRun(dir, true);
    const made = context.plan(entry, command, setup, client && record.tmux ? { client, name: record.tmux.name } : null);
    const meta = await context.meta(entry, made);
    record.command = made.command;
    context.save(entry);
    stay(entry);
    entry.link?.close();
    entry.link = null;
    const state = await host.launch(dir, meta);
    if (state.status === "exited") throw new Error(closedLine(account, state.exitCode));
    context.follow(entry, await host.connect(record.socketPath));
  }

  const closedLine = (account: string, code: number | null) => `Claude closed again on ${nameOf(account)} before anything was said there${code === null ? "" : ` (exit code ${code})`}.`;

  /** The record as it was before the switch; what runs, if something does, is followed, and else the session has ended. */
  async function fail(entry: Entry, reason: string) {
    const { record } = entry;
    const { from, conversation, pane } = record.switching!;
    record.account = from;
    record.conversation = conversation;
    step(entry, { phase: "failed", reason, back: false, pane: null });
    if (pane !== null) await tmux?.letPaneGo(pane).catch((err: unknown) => log(`session ${record.id}: could not let go of its pane: ${(err as Error).message}`));
    if (!entry.link) await context.settle(entry);
  }

  function begin(entry: Entry, resumed = false) {
    const { record } = entry;
    context.hush(entry);
    entry.swap = (async () => {
      try {
        const wasStarting = resumed && record.switching!.phase === "starting";
        if (record.switching!.phase === "closing") {
          await close(entry);
          stay(entry);
          step(entry, { phase: "starting" });
        }
        await open(entry, wasStarting);
        stay(entry);
        step(entry, { phase: "opened", pane: null });
        if (!entry.link) await context.settle(entry); // (its tmux client went away meanwhile, or it has ended already)
      } catch (err) {
        if (err instanceof Left || !context.goesOn(entry)) return;
        log(`session ${record.id}: switching to ${record.switching!.to} failed: ${(err as Error).message}`);
        await fail(entry, sentence((err as Error).message));
      }
    })()
      .catch((err: unknown) => log(`session ${record.id}: switching: ${(err as Error).message}`))
      .finally(() => {
        entry.swap = null;
      });
  }
  const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? "" : ".");

  // ---- waiting for the turn's end ----------------------------------------------------------------
  function stopWaiting(entry: Entry) {
    clearInterval(waiting.get(entry));
    waiting.delete(entry);
  }

  function wait(entry: Entry) {
    if (waiting.has(entry)) return;
    let since: number | null = null;
    const timer = setInterval(() => {
      const { switching } = entry.record;
      if (!context.goesOn(entry) || !isLive(entry) || switching?.phase !== "waiting") return stopWaiting(entry);
      if (isWorking(entry) || !entry.link) return void (since = null);
      since ??= Date.now();
      if (Date.now() - since < SETTLED_MS) return;
      stopWaiting(entry);
      const problem = problemOf(entry) ?? accountProblem(entry, switching.to); // (a lot can change while it waits)
      if (problem !== null) return step(entry, { phase: "failed", reason: problem, untouched: true });
      step(entry, { phase: "closing", conversation: entry.record.conversation });
      begin(entry);
    }, LOOK_MS);
    timer.unref();
    waiting.set(entry, timer);
  }

  return {
    check(entry: Entry): SwitchCheck {
      const { record } = entry;
      const problem = problemOf(entry);
      return {
        problem,
        working: isLive(entry) && isWorking(entry),
        background: entry.background,
        fresh: record.conversation?.said === false,
        accounts: accounts.rows().filter(({ id, cli }) => cli === "claude" && id !== record.account).map(({ id }) => ({ id, problem: problem === null ? accountProblem(entry, id) : null })),
      };
    },

    /** Does Claude have a command running (in the background, when no turn is)? Null: that cannot be told. */
    async runsCommands({ record, link }: Entry): Promise<boolean | null> {
      const pane = record.tmux ? await tmux?.paneRef(rememberedTmux(context.dirOf(record.id)), null).catch(() => null) : null;
      const root = record.tmux ? pane?.pid : link?.state.childPid;
      return root == null ? null : claudeRunsCommands(root, env);
    },

    /** The body of POST /api/sessions/:id/switch. Returns when it is stored; the rest goes on by itself. */
    start(entry: Entry, body: unknown): void {
      const { record } = entry;
      const { account, when } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
      if (typeof account !== "string" || !accounts.find(account)) throw badInput("unknown account");
      if (when !== "turn-end" && when !== "now") throw badInput('when must be "turn-end" or "now"');
      if (isBetween(entry)) {
        if (target(record.switching!) === account) return; // a second click
        throw wrongState(`it is being moved to ${nameOf(target(record.switching!))} right now`);
      }
      if (account === record.account) throw badInput(`it runs in ${nameOf(account)} already`);
      const problem = problemOf(entry) ?? accountProblem(entry, account);
      if (problem !== null) throw wrongState(problem);
      accounts.setup(account); // (may refuse: before anything is closed)
      const stored: StoredSwitch = { from: record.account!, to: account, phase: "waiting", at: new Date().toISOString(), reason: null, conversation: record.conversation, back: false, quiet: false, pane: null };
      if (when === "turn-end" && isWorking(entry)) {
        if (record.switching?.phase === "waiting" && record.switching.to === account) return;
        record.switching = stored;
        context.save(entry);
        return wait(entry);
      }
      stopWaiting(entry);
      record.switching = { ...stored, phase: "closing" };
      context.save(entry);
      begin(entry);
    },

    /** Stops waiting, or puts away what there is to say about a switch. */
    dismiss(entry: Entry): void {
      const { switching } = entry.record;
      if (!switching) return;
      if (isBetween(entry)) throw wrongState("Claude is being opened again right now; that cannot be stopped");
      stopWaiting(entry);
      if (switching.phase === "opened") return step(entry, { quiet: true });
      entry.record.switching = null;
      context.save(entry);
    },

    /** After a switch that failed and left the session ended: open it again where it was. */
    back(entry: Entry): void {
      const { record } = entry;
      if (isBetween(entry)) return; // a second click
      if (record.switching?.phase !== "failed") throw wrongState("there is no failed switch to go back from");
      if (isLive(entry)) throw wrongState("it is still running");
      const full = context.full();
      if (full !== null) throw wrongState(full);
      accounts.setup(record.switching.from);
      record.switching = { ...record.switching, phase: "starting", at: new Date().toISOString(), reason: null, back: true, quiet: true, pane: null };
      context.wake(entry);
      context.save(entry);
      begin(entry);
    },

    /** After a start of this server. */
    carryOn(entry: Entry): void {
      if (isBetween(entry)) begin(entry, true);
      else if (entry.record.switching?.phase === "waiting") wait(entry);
    },

    /** The session has ended, outside of a switch: what that means for one it had. To be called before the record is stored. */
    ended({ record }: Entry, byItself: boolean): void {
      const { switching } = record;
      if (!switching || (switching.phase === "failed" && !switching.untouched)) return;
      if (switching.phase !== "opened" || !byItself) return void (record.switching = null);
      const account = target(switching);
      record.account = switching.from;
      record.conversation = switching.conversation;
      record.switching = { ...switching, phase: "failed", reason: closedLine(account, record.exitCode), back: false, quiet: false };
    },

    /** What a hook of Claude Code says (see AttentionManager.noteClaude). */
    note(entry: Entry, claude: unknown, idle: boolean): void {
      const note = parseClaudeNote(claude);
      const { record } = entry;
      if (!note || record.tmux?.role === "attach") return;
      const before = record.conversation;
      const next = nextConversation(before, note, idle);
      if (note.event === "Stop" || note.event === "StopFailure" || idle) entry.turnEndedAt = Date.now();
      if (note.tasks !== null) entry.background = note.tasks;
      // Said and heard in the new account: the switch is over.
      const over = note.event === "UserPromptSubmit" && record.switching?.phase === "opened";
      if (over) record.switching = null;
      if (!over && before && before.id === next.id && before.said === next.said && before.file === next.file && before.working === next.working) return;
      record.conversation = next;
      context.save(entry);
    },

    close(): void {
      for (const timer of waiting.values()) clearInterval(timer);
      waiting.clear();
    },
  };
}
