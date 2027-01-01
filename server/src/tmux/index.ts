// tmux as the rest of the server sees it: is it there, which sessions exist, and the few things TDZ
// does to them. See "tmux" in shared/api.ts. Every call is a short-lived tmux process with a
// deadline; nothing here keeps a connection to the tmux server.
//
// One rule runs through all of it: a session's NAME is never given to tmux. tmux reads a target
// like "$4" as "the session with id 4" whatever is called that, and an argument ending in ";" as
// the end of a command — so a session somebody named "$4" or "work;" would make a command aimed at
// it land on another session. TDZ looks the name up itself, in a list asked for at that moment,
// by plain string equality, and aims at tmux's own id for the session ("$12"), which holds nothing
// but digits.
import { existsSync } from "node:fs";
import type { PaneBox, TmuxPane, TmuxStatus } from "../../../shared/api.ts";
import { STOP_STEP_MS } from "../../../host/src/protocol.ts";
import type { Snapshot } from "../../../host/src/protocol.ts";
import { run } from "../child.ts";
import type { RunResult } from "../child.ts";
import { terminalEnv } from "../sessions/command.ts";
import { DEFAULT_CHROME, chromeFromOptions, chromeOf } from "./chrome.ts";
import type { Chrome } from "./chrome.ts";
import { captureArgs, clientFlags, respawnArgs, saveFinalScreen, textArgs } from "./launch.ts";
import type { KnownTmux, TmuxClient } from "./launch.ts";
import { CLIENTS_FORMAT, DETAILS_FORMAT, IDS_FORMAT, LAYOUT_FORMAT, PANES_FORMAT, PANES_SHOWN_FORMAT, PANE_STATE_FORMAT, parseClients, parseDetails, parseIds, parseLayout, parsePaneState, parsePanes, parsePanesShown } from "./list.ts";
import type { ListedSession, Pane, PaneState, ShownPane } from "./list.ts";
import { locateTmux, optionFromConfig, prefixFromConfig } from "./locate.ts";
import type { Located } from "./locate.ts";
import { growTree, signalTree } from "./process-tree.ts";
import type { Tree } from "./process-tree.ts";

const COMMAND_TIMEOUT_MS = 2000;
const OUTPUT_MAX_BYTES = 1024 * 1024;
/** Room for a pane's text with its history: the most lines asked for, on a wide terminal. */
const PANE_TEXT_MAX_BYTES = 4 * OUTPUT_MAX_BYTES;
/** The session list is asked for by every open browser tab every few seconds; one round of tmux processes serves them all for this long. */
const LIST_CACHE_MS = 1000;
/** Sessions whose details are asked for at the same moment. */
const LIST_PARALLEL = 8;
/** While tmux is missing it is looked for again when someone asks — but a login shell is not started more often than this. */
const LOOK_AGAIN_MS = 30_000;
const PREFIX_CACHE_MS = 30_000;
/** A prefix key as tmux prints one ("C-b", "M-Space", "^A", "F12"); anything else a tmux might print is not shown. */
const PREFIX_KEY = /^[\w^-]{1,20}$/;

export type TmuxDeps = {
  /** The environment sessions inherit: tmux commands must reach the same tmux server the sessions' clients do. */
  env: NodeJS.ProcessEnv;
  /** "tmuxPath" / TDZ_TMUX, when set. */
  configuredPath: string | null;
  home: string;
  /** The pause between hang-up, terminate and kill when a session TDZ started in tmux is stopped; the session hosts' by default. */
  stopStepMs?: number;
  log: (message: string) => void;
};

/** tmux is there but did not do what was asked (it timed out, or refused for a reason of its own). */
export class TmuxFailure extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "TmuxFailure";
  }
}

/** One particular pane: tmux's id for it and the process it was made with, which tells it from a later one with the same id. */
export type PaneRef = { id: string; pid: number };

export type TmuxService = ReturnType<typeof createTmux>;

export function createTmux(deps: TmuxDeps) {
  const env = terminalEnv(deps.env);
  const stepMs = deps.stopStepMs ?? STOP_STEP_MS;
  let closed = false;

  // ---- is tmux there? ---------------------------------------------------------------------------
  let located: Located = { path: null, reason: "still looking for tmux; ask again in a moment" };
  let lookedAt = 0;
  let looking: Promise<void> | null = null;
  function look(): Promise<void> {
    looking ??= locateTmux({ configured: deps.configuredPath, env })
      .then((found) => {
        located = found;
        lookedAt = Date.now();
      })
      .finally(() => {
        looking = null;
      });
    return looking;
  }
  const firstLook = look();

  /** Uninstalled since it was found: says so from now on, and has it looked for again at the next chance. */
  function noticeGone(): void {
    if (located.path === null || existsSync(located.path)) return;
    located = { path: null, reason: `${located.path} is gone` };
    lookedAt = 0;
  }

  /** Where tmux is; the first call waits for the look at startup, and a tmux that was missing is looked for again now and then. */
  async function path(): Promise<string | null> {
    await firstLook;
    noticeGone();
    if (located.path === null && Date.now() - lookedAt > LOOK_AGAIN_MS) await look();
    return located.path;
  }

  /**
   * Runs a tmux command. Throws when tmux is not available. "-u": names and paths are UTF-8
   * whatever the server's locale says. Every argument is fixed text or one of tmux's own ids.
   */
  async function tmux(args: readonly string[], maxBytes = OUTPUT_MAX_BYTES): Promise<RunResult> {
    const file = await path();
    if (file === null) throw new TmuxFailure(located.path === null ? located.reason : "tmux is not available");
    const result = await run(file, ["-u", ...args], { env, timeoutMs: COMMAND_TIMEOUT_MS, maxBytes });
    // Uninstalled since it was found: say so from now on, and look again later.
    if (result.problem === "was not found") located = { path: null, reason: `${file} is gone` };
    return result;
  }
  const reasonOf = (result: RunResult) => (result.problem !== null ? `tmux ${result.problem}` : result.stderr.trim().split("\n")[0]?.slice(0, 200) || `tmux ended with code ${result.code}`);
  /** tmux's ways of saying that no tmux server is running — which is not an error, just an empty world. */
  const noServer = (result: RunResult) => result.problem === null && /no server running|error connecting to|failed to connect to server|no sessions/i.test(result.stderr);
  const notThere = (result: RunResult) => noServer(result) || (result.problem === null && /can't find (session|window|pane)|session not found|no such session/i.test(result.stderr));

  // ---- the sessions ----------------------------------------------------------------------------
  async function listNow(): Promise<ListedSession[]> {
    const asked = await tmux(["list-sessions", "-F", IDS_FORMAT]);
    if (asked.code !== 0) {
      if (noServer(asked)) return [];
      throw new TmuxFailure(reasonOf(asked));
    }
    const ids = parseIds(asked.stdout);
    const found: (ListedSession | null)[] = [];
    for (let at = 0; at < ids.length; at += LIST_PARALLEL) {
      found.push(...(await Promise.all(ids.slice(at, at + LIST_PARALLEL).map(async (id) => {
        const details = await tmux(["display-message", "-p", "-t", id, DETAILS_FORMAT]);
        return details.code === 0 ? parseDetails(id, details.stdout) : null; // gone in this very moment, or not readable: not listed
      }))));
    }
    return found.filter((session): session is ListedSession => session !== null);
  }
  let list: { at: number; sessions: Promise<ListedSession[]> } | null = null;
  /** Every tmux session on the machine. `fresh`: asked now, not from the short-lived cache. */
  function sessions(fresh = false): Promise<ListedSession[]> {
    if (fresh || !list || Date.now() - list.at > LIST_CACHE_MS) {
      const asked = { at: Date.now(), sessions: listNow() };
      list = asked;
      asked.sessions.catch(() => {
        if (list === asked) list = null; // a failure is not remembered
      });
    }
    return list.sessions;
  }

  /** A session's panes; null when tmux has no session with that id (any more). Throws when tmux cannot say. */
  async function panes(id: string): Promise<Pane[] | null> {
    const result = await tmux(["list-panes", "-s", "-t", id, "-F", PANES_FORMAT]);
    if (result.code === 0) return parsePanes(result.stdout);
    if (notThere(result)) return null;
    throw new TmuxFailure(reasonOf(result));
  }

  /**
   * tmux's id for the session meant, or null when there is none. The session TDZ remembers
   * (`known`) is found by its id as long as one of the processes it was started with is still in
   * it — so also after somebody renamed it; otherwise the one whose name is exactly `name`, in a
   * list asked for now. Throws when tmux cannot say.
   */
  async function find(name: string, known?: KnownTmux | null): Promise<string | null> {
    if (known && (await panes(known.id))?.some((pane) => known.panes.includes(pane.pid))) return known.id;
    return (await sessions(true)).find((session) => session.name === name)?.id ?? null;
  }

  /** Does this tmux session exist? null: tmux could not say (not available, timed out). */
  async function has(name: string, known?: KnownTmux | null): Promise<boolean | null> {
    try {
      return (await find(name, known)) !== null;
    } catch {
      return null;
    }
  }

  /**
   * The pane a client shows, with up to `lines` of its history; null when tmux has no such client
   * (any more). Asked by the client's process and not by the session it was started on: a client can
   * be switched to another session, and what counts is what the person is looking at.
   */
  async function paneOf(clientPid: number, lines: number): Promise<TmuxPane | null> {
    const clients = await tmux(["list-clients", "-F", CLIENTS_FORMAT]);
    if (clients.code !== 0) {
      if (notThere(clients)) return null;
      throw new TmuxFailure(reasonOf(clients));
    }
    const shown = parseClients(clients.stdout).find((client) => client.pid === clientPid);
    if (!shown) return null;
    const captured = await tmux(textArgs(shown.pane, lines), PANE_TEXT_MAX_BYTES);
    if (captured.code !== 0) {
      if (notThere(captured)) return null;
      throw new TmuxFailure(reasonOf(captured));
    }
    if (captured.truncated) throw new TmuxFailure("the pane holds too much text"); // what is missing would be the latest output
    return { text: captured.stdout, bracketedPaste: shown.bracketedPaste };
  }

  /** Where the panes are on a client's screen (one short tmux command); null when tmux has no such client (any more). */
  async function layoutOf(clientPid: number): Promise<PaneBox[] | null> {
    const result = await tmux(["list-clients", "-F", LAYOUT_FORMAT]);
    if (result.code === 0) return parseLayout(clientPid, result.stdout);
    if (notThere(result)) return null;
    throw new TmuxFailure(reasonOf(result));
  }

  /**
   * What the pane of each tmux client shows now (title, command, folder), by the client's process:
   * one short tmux command, however many there are. Empty when no tmux server runs. Throws when tmux cannot say.
   */
  async function panesShown(): Promise<Map<number, ShownPane>> {
    const result = await tmux(["list-clients", "-F", PANES_SHOWN_FORMAT]);
    if (result.code === 0) return parsePanesShown(result.stdout);
    if (notThere(result)) return new Map();
    throw new TmuxFailure(reasonOf(result));
  }

  // ---- typing into one pane -----------------------------------------------------------------------
  /** The pane a session's command runs in: for one TDZ started the pane it was started with, else the one its client shows now. Null: cannot be told. */
  async function paneRef(known: KnownTmux | null, clientPid: number | null): Promise<PaneRef | null> {
    if (known) return (await panes(known.id))?.find((pane) => known.panes.includes(pane.pid)) ?? null;
    const clients = clientPid === null ? null : await tmux(["list-clients", "-F", CLIENTS_FORMAT]);
    const shown = clients?.code === 0 ? parseClients(clients.stdout).find((client) => client.pid === clientPid) : undefined;
    const state = shown && (await paneState(shown.pane));
    return shown && state ? { id: shown.pane, pid: state.pid } : null;
  }

  async function paneState(id: string): Promise<PaneState | null> {
    const result = await tmux(["display-message", "-p", "-t", id, PANE_STATE_FORMAT]);
    return result.code === 0 ? parsePaneState(result.stdout) : null;
  }

  /** What a pane shows now, with its colors; null when it is gone, or is not in a state in which keys reach its program and nobody else. */
  async function paneScreen({ id, pid }: PaneRef): Promise<(Snapshot & { cursorRow: number; bracketedPaste: boolean }) | null> {
    const state = await paneState(id);
    if (state?.pid !== pid || !state.typable) return null;
    const captured = await tmux(["capture-pane", "-p", "-e", "-t", id], PANE_TEXT_MAX_BYTES);
    if (captured.code !== 0 || captured.truncated) return null;
    return { cols: state.cols, rows: state.rows, data: captured.stdout.replace(/\n$/, "").replaceAll("\n", "\r\n"), cursorRow: state.cursorRow, bracketedPaste: state.bracketedPaste };
  }

  /** Pastes a line of text into a pane, the way the terminal would; null: presses Enter there. The buffer it goes through is TDZ's own, and gone after. */
  async function typeIntoPane({ id }: PaneRef, text: string | null): Promise<void> {
    // (tmux reads a ";" at the end of an argument as the end of the command)
    const args = text === null ? ["send-keys", "-t", id, "Enter"] : ["set-buffer", "-b", "tdz-message", "--", text.replace(/;$/, "\\;"), ";", "paste-buffer", "-p", "-d", "-b", "tdz-message", "-t", id];
    const result = await tmux(args);
    if (result.code !== 0) throw new TmuxFailure(reasonOf(result));
  }

  async function killById(id: string): Promise<void> {
    const result = await tmux(["kill-session", "-t", id]);
    list = null;
    if (result.code !== 0 && !notThere(result)) throw new TmuxFailure(reasonOf(result));
  }

  // ---- stopping a session TDZ started ---------------------------------------------------------
  const stopTimers = new Set<NodeJS.Timeout>();
  /**
   * Ends a tmux session and what runs in it, the way a session host ends a command: the tmux
   * session is killed (which hangs up its terminals) and everything that ran in its panes is sent
   * hang-up, then — whatever is left after a step — terminate, then kill; or kill at once for "now".
   * Killing the tmux session alone would leave a program that ignores the hang-up running with no
   * terminal and no way to reach it. What the session is showing is first saved into `screenDir`
   * as its last screen. When tmux does not answer, the processes TDZ remembers from the session's
   * start are signalled all the same: a tmux that hangs must not keep an agent running.
   */
  async function end(name: string, known: KnownTmux | null, mode: "polite" | "now", screenDir: string): Promise<void> {
    let id: string | null = null;
    let roots = known?.panes ?? [];
    try {
      id = await find(name, known);
      const inside = id === null ? null : await panes(id);
      if (id === null || inside === null) return; // tmux says there is no such session: nothing of it is left to end
      roots = [...new Set([...inside.map((pane) => pane.pid), ...(known?.id === id ? known.panes : [])])];
      const showing = inside.find((pane) => pane.showing) ?? inside[0];
      const captured = showing ? await tmux(captureArgs(showing.id)) : null;
      if (captured?.code === 0) saveFinalScreen(screenDir, captured.stdout);
    } catch (err) {
      deps.log(`tmux did not say what is in ${name} (${(err as Error).message}); stopping the processes it was started with`);
    }
    let tree: Tree = (await growTree(new Map(), roots, env)) ?? new Map(roots.map((pid) => [pid, pid]));
    if (id !== null) await killById(id).catch((err: unknown) => deps.log(`tmux kill-session for ${name} failed: ${(err as Error).message}`));
    if (mode === "now") return signalTree(tree, "SIGKILL");
    signalTree(tree, "SIGHUP");
    const later = (signal: NodeJS.Signals, afterMs: number) => {
      const timer = setTimeout(() => {
        stopTimers.delete(timer);
        void growTree(tree, [], env).then((left) => {
          if (closed || !left) return; // without a fresh look at the process table a remembered pid may be someone else's by now
          tree = left;
          signalTree(tree, signal);
        });
      }, afterMs);
      timer.unref(); // a server on its way out does not wait for this
      stopTimers.add(timer);
    };
    later("SIGTERM", stepMs);
    later("SIGKILL", 2 * stepMs);
  }

  // ---- opening Claude again in its pane ----------------------------------------------------------
  // The command of a pane is replaced while the pane stays, and with it the tmux session, its other windows and whoever is attached to it.

  /** Has the pane with TDZ's command stay when that command ends. Null: tmux has no such session. Throws when tmux cannot do it. */
  async function holdPane(name: string, known: KnownTmux | null): Promise<Pane | null> {
    const id = await find(name, known);
    const inside = id === null ? null : await panes(id);
    if (!inside) return null;
    const pane = inside.find((candidate) => known?.panes.includes(candidate.pid)) ?? (inside.length === 1 ? inside[0] : undefined);
    if (!pane) throw new TmuxFailure("TDZ does not know which of its panes Claude is in");
    const set = await tmux(["set-option", "-p", "-t", pane.id, "remain-on-exit", "on"]);
    if (set.code !== 0) throw new TmuxFailure(reasonOf(set));
    return pane;
  }

  /** What became of a pane; null when it is gone. Throws when tmux cannot say. */
  async function paneNow(paneId: string): Promise<Pane | null> {
    const result = await tmux(["display-message", "-p", "-t", paneId, PANES_FORMAT]);
    const pane = result.code === 0 ? parsePanes(result.stdout)[0] : undefined;
    if (pane?.id === paneId) return pane;
    if (result.code === 0 || notThere(result)) return null;
    throw new TmuxFailure(reasonOf(result));
  }

  /** Runs the session's run script in a pane that was held, and lets the pane close with it again: one line of commands, which tmux runs at once. */
  async function respawnPane(paneId: string, sessionDir: string): Promise<void> {
    const result = await tmux([...respawnArgs(paneId, sessionDir), ";", "set-option", "-p", "-u", "-t", paneId, "remain-on-exit"]);
    if (result.code !== 0) throw new TmuxFailure(reasonOf(result));
  }

  /** The command goes on after all, or nothing will run in the pane again: no more staying; one that is empty closes. */
  async function letPaneGo(paneId: string): Promise<void> {
    await tmux(["set-option", "-p", "-u", "-t", paneId, "remain-on-exit"]);
    if ((await paneNow(paneId))?.dead) await tmux(["kill-pane", "-t", paneId]);
  }

  // ---- what a client's screen looks like, and the prefix key ------------------------------------
  /**
   * Which rows of a client's screen are tmux's own. `id`: the session the client will be on;
   * null: a session about to be made, which gets what tmux gives every new session. Never fails:
   * when tmux cannot say, the person's configuration is read; when that does not say either, one
   * row at the bottom.
   */
  async function chrome(id: string | null): Promise<Chrome> {
    try {
      if (id !== null) {
        // A session's options as it has them, inherited ones included: tmux fills option names in like any format variable.
        const result = await tmux(["display-message", "-p", "-t", id, "#{status}:#{status-position}:#{pane-border-status}"]);
        const match = result.code === 0 ? /^(on|off|[2-5]):(top|bottom):(off|top|bottom)?\r?\n?$/.exec(result.stdout) : null;
        if (match) return chromeOf(match[1]!, match[2]!, match[3] ?? "off");
      }
      const global = await tmux(["show-options", "-g"]);
      const known = global.code === 0 ? chromeFromOptions(global.stdout) : null;
      if (known) return known;
    } catch {
      // tmux is not available; a session cannot be started either
    }
    const status = optionFromConfig(deps.home, env, "status", "on");
    return status === null ? DEFAULT_CHROME : chromeOf(status, optionFromConfig(deps.home, env, "status-position", "bottom") ?? "bottom");
  }

  let prefix: { at: number; value: string | null } | null = null;
  /** The prefix key: a running tmux server's own answer, else what the person's configuration would give a new one. */
  async function prefixKey(): Promise<string | null> {
    if (prefix && Date.now() - prefix.at < PREFIX_CACHE_MS) return prefix.value;
    let value: string | null = null;
    try {
      const result = await tmux(["show-options", "-gv", "prefix"]);
      value = result.code === 0 ? (result.stdout.split("\n")[0] ?? null) : null;
    } catch {
      // not available
    }
    value ??= prefixFromConfig(deps.home, env);
    if (value !== null && !PREFIX_KEY.test(value)) value = null;
    prefix = { at: Date.now(), value };
    return value;
  }

  return {
    /** The tmux to start clients with; null when there is none. */
    async client(): Promise<TmuxClient | null> {
      const file = await path();
      return file !== null && located.path !== null ? { file, flags: clientFlags(located.features) } : null;
    },
    sessions,
    find,
    has,
    end,
    chrome,
    paneOf,
    layoutOf,
    panesShown,
    paneRef,
    paneScreen,
    typeIntoPane,
    holdPane,
    paneNow,
    respawnPane,
    letPaneGo,

    /** What to remember of a session TDZ has just started: its id and the processes in its panes. Null while tmux does not have it (yet) or cannot say. */
    async identify(name: string): Promise<KnownTmux | null> {
      try {
        const id = await find(name);
        const inside = id === null ? null : await panes(id);
        return id !== null && inside && inside.length > 0 ? { id, panes: inside.map((pane) => pane.pid) } : null;
      } catch {
        return null;
      }
    },

    /** tmux kill-session for the session with exactly this name. False when there is none. */
    async kill(name: string): Promise<boolean> {
      const id = await find(name);
      if (id === null) return false;
      await killById(id);
      return true;
    },

    /** Over once the look for tmux at startup is: until then `problem` has no answer worth showing. */
    looked: firstLook,
    /** Why tmux cannot be used right now; null when it can. Does not wait: for checks that must answer at once. */
    problem(): string | null {
      noticeGone();
      return located.path === null ? located.reason : null;
    },

    async status(): Promise<TmuxStatus> {
      await path();
      if (located.path === null) return { available: false, version: null, path: null, reason: located.reason, prefix: null };
      return { available: true, version: located.version, path: located.path, reason: null, prefix: await prefixKey() };
    },

    close(): void {
      closed = true;
      for (const timer of stopTimers) clearTimeout(timer);
      stopTimers.clear();
    },
  };
}
